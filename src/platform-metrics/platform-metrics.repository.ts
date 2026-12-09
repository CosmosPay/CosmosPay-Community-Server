import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { mergePoints } from '@/platform-metrics/metric-math';
import type { MetricPoint } from '@/platform-metrics/platform-metric-sources';
import { PrismaService } from '@/prisma/prisma.service';

/** Rows written per statement: a backfill of a year is a few thousand. */
const WRITE_BATCH = 500;

/** The cursor row a source's own progress is kept in (`key` ''). */
const SOURCE_KEY = '';

/** The job's lease, so one replica runs at a time across the network calls. */
const LEASE_SOURCE = '_job';
const LEASE_KEY = 'lease';

/** A source's figures over a period, summed per metric and dimension. */
export interface PeriodRow {
  source: string;
  metric: string;
  dimension: string;
  /** SUM over the period's days, as Postgres prints a numeric. */
  sum: string;
  /** The largest single day. */
  max: string;
  /** The value on the period's last day with a row. */
  last: string;
  /** Days with a row. */
  days: number;
}

/** One day of a series. */
export interface SeriesRow {
  day: string;
  source: string;
  metric: string;
  dimension: string;
  value: string;
}

/** Where a per-key scan stands (`platform_metric_cursor`). */
export interface ScanCursor {
  cursor: string;
  through: string | null;
}

type Db = Pick<PrismaService, '$queryRaw' | '$executeRaw'>;

/**
 * Every read and write of the three platform-metrics tables. Figures are
 * written by upsert on (day, source, metric, dimension): `upsert` replaces a
 * day's value (a daily source computing a day again), `increment` adds to it
 * (the on-chain scan, whose deltas are committed with the cursor that produced
 * them, so a rerun cannot add the same transfer twice).
 */
@Injectable()
export class PlatformMetricsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Writes `points` under `source`, replacing what a day already held. */
  async upsert(source: string, points: readonly MetricPoint[]): Promise<void> {
    const merged = mergePoints(points);
    for (let i = 0; i < merged.length; i += WRITE_BATCH) {
      await this.prisma.$executeRaw(
        upsertSql(source, merged.slice(i, i + WRITE_BATCH), 'replace'),
      );
    }
  }

  /** The last day `source` completed, or null before its first run. */
  async sourceThrough(source: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ through: string | null }[]>`
      SELECT to_char("through", 'YYYY-MM-DD') AS "through"
      FROM "platform_metric_cursor"
      WHERE "source" = ${source} AND "key" = ${SOURCE_KEY}`;
    return rows[0]?.through ?? null;
  }

  /** Every source's last completed day, for the summary's coverage. */
  async allSourcesThrough(): Promise<Record<string, string | null>> {
    const rows = await this.prisma.$queryRaw<
      { source: string; through: string | null }[]
    >`
      SELECT "source", to_char("through", 'YYYY-MM-DD') AS "through"
      FROM "platform_metric_cursor"
      WHERE "key" = ${SOURCE_KEY} AND "source" <> ${LEASE_SOURCE}`;
    return Object.fromEntries(rows.map((r) => [r.source, r.through]));
  }

  async setSourceThrough(source: string, day: string): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "platform_metric_cursor" ("source", "key", "cursor", "through", "updatedAt")
      VALUES (${source}, ${SOURCE_KEY}, '', ${day}::date, now())
      ON CONFLICT ("source", "key")
      DO UPDATE SET "through" = EXCLUDED."through", "updatedAt" = now()`;
  }

  /** Every per-key cursor of `source` (the source's own row excluded). */
  async cursors(source: string): Promise<Map<string, ScanCursor>> {
    const rows = await this.prisma.$queryRaw<
      { key: string; cursor: string; through: string | null }[]
    >`
      SELECT "key", "cursor", to_char("through", 'YYYY-MM-DD') AS "through"
      FROM "platform_metric_cursor"
      WHERE "source" = ${source} AND "key" <> ${SOURCE_KEY}`;
    return new Map(
      rows.map((r) => [r.key, { cursor: r.cursor, through: r.through }]),
    );
  }

  /**
   * Moves one key's cursor from `expected` (null: it has none yet) to `next`
   * and adds `points` to the figures, in one transaction. False, with nothing
   * written, when the cursor is no longer `expected`: another run already
   * committed those operations, and adding them again would count them twice.
   */
  async commitIncrement(
    source: string,
    key: string,
    expected: string | null,
    next: ScanCursor,
    points: readonly MetricPoint[],
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved =
        expected === null
          ? await tx.$executeRaw`
              INSERT INTO "platform_metric_cursor" ("source", "key", "cursor", "through", "updatedAt")
              VALUES (${source}, ${key}, ${next.cursor}, ${next.through}::date, now())
              ON CONFLICT ("source", "key") DO NOTHING`
          : await tx.$executeRaw`
              UPDATE "platform_metric_cursor"
              SET "cursor" = ${next.cursor}, "through" = ${next.through}::date, "updatedAt" = now()
              WHERE "source" = ${source} AND "key" = ${key} AND "cursor" = ${expected}`;
      if (moved !== 1) return false;
      await incrementIn(tx, source, points);
      return true;
    });
  }

  /**
   * Takes the job's lease until `now + ms` unless another run holds an
   * unexpired one. ISO timestamps compare as strings, so the condition is one
   * statement and two replicas cannot both win it.
   */
  async claimLease(now: Date, ms: number): Promise<boolean> {
    const until = new Date(now.getTime() + ms).toISOString();
    const rows = await this.prisma.$queryRaw<{ claimed: number }[]>`
      INSERT INTO "platform_metric_cursor" ("source", "key", "cursor", "updatedAt")
      VALUES (${LEASE_SOURCE}, ${LEASE_KEY}, ${until}, now())
      ON CONFLICT ("source", "key")
      DO UPDATE SET "cursor" = EXCLUDED."cursor", "updatedAt" = now()
      WHERE "platform_metric_cursor"."cursor" < ${now.toISOString()}
      RETURNING 1 AS "claimed"`;
    return rows.length === 1;
  }

  async releaseLease(): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "platform_metric_cursor" SET "cursor" = '', "updatedAt" = now()
      WHERE "source" = ${LEASE_SOURCE} AND "key" = ${LEASE_KEY}`;
  }

  /** Every figure from `from` to `to`, summed per source, metric and dimension. */
  periodRows(from: string, to: string): Promise<PeriodRow[]> {
    return this.prisma.$queryRaw<PeriodRow[]>`
      SELECT "source", "metric", "dimension",
             SUM("value")::text AS "sum",
             MAX("value")::text AS "max",
             (array_agg("value" ORDER BY "day" DESC))[1]::text AS "last",
             COUNT(*)::int AS "days"
      FROM "platform_metric_daily"
      WHERE "day" BETWEEN ${from}::date AND ${to}::date
      GROUP BY "source", "metric", "dimension"`;
  }

  /** The daily series of `source` (and `metric` when given), oldest first. */
  series(
    source: string,
    metric: string | undefined,
    from: string,
    to: string,
  ): Promise<SeriesRow[]> {
    const byMetric = metric
      ? Prisma.sql`AND "metric" = ${metric}`
      : Prisma.empty;
    return this.prisma.$queryRaw<SeriesRow[]>`
      SELECT to_char("day", 'YYYY-MM-DD') AS "day", "source", "metric", "dimension",
             "value"::text AS "value"
      FROM "platform_metric_daily"
      WHERE "source" = ${source} ${byMetric}
        AND "day" BETWEEN ${from}::date AND ${to}::date
      ORDER BY "day", "metric", "dimension"`;
  }

  /** The stored daily USD prices from `from` to `to`, by day and symbol. */
  async dayPrices(
    source: string,
    from: string,
    to: string,
  ): Promise<Map<string, Record<string, number>>> {
    const rows = await this.prisma.$queryRaw<
      { day: string; symbol: string; price: string }[]
    >`
      SELECT to_char("day", 'YYYY-MM-DD') AS "day", "dimension" AS "symbol", "value"::text AS "price"
      FROM "platform_metric_daily"
      WHERE "source" = ${source} AND "metric" = 'usd'
        AND "day" BETWEEN ${from}::date AND ${to}::date`;
    const out = new Map<string, Record<string, number>>();
    for (const row of rows) {
      const price = Number(row.price);
      if (!(price > 0)) continue;
      const day = out.get(row.day) ?? {};
      day[row.symbol] = price;
      out.set(row.day, day);
    }
    return out;
  }

  /** A frozen summary, or null. */
  async snapshot(
    period: string,
  ): Promise<{ summary: unknown; createdAt: Date } | null> {
    const row = await this.prisma.platformMetricSnapshot.findUnique({
      where: { period },
    });
    return row ? { summary: row.summary, createdAt: row.createdAt } : null;
  }

  /** The periods already frozen. */
  async snapshotPeriods(): Promise<Set<string>> {
    const rows = await this.prisma.platformMetricSnapshot.findMany({
      select: { period: true },
    });
    return new Set(rows.map((r) => r.period));
  }

  /** Freezes `period` once; a second call (another replica) changes nothing. */
  async saveSnapshot(period: string, summary: object): Promise<void> {
    await this.prisma.platformMetricSnapshot.createMany({
      data: [{ period, summary: summary }],
      skipDuplicates: true,
    });
  }
}

/** Adds `points` to the stored figures, inside the caller's transaction. */
async function incrementIn(
  db: Db,
  source: string,
  points: readonly MetricPoint[],
): Promise<void> {
  const merged = mergePoints(points);
  for (let i = 0; i < merged.length; i += WRITE_BATCH) {
    await db.$executeRaw(
      upsertSql(source, merged.slice(i, i + WRITE_BATCH), 'add'),
    );
  }
}

/**
 * One multi-row upsert. `replace` sets the stored value to the new one (a day
 * computed again); `add` adds to it (an increment). Exported for its spec,
 * which pins both conflict clauses.
 */
export function upsertSql(
  source: string,
  points: readonly MetricPoint[],
  mode: 'replace' | 'add',
): Prisma.Sql {
  const values = Prisma.join(
    points.map(
      (p) =>
        Prisma.sql`(${p.day}::date, ${source}, ${p.metric}, ${p.dimension}, ${String(p.value)}::numeric, now())`,
    ),
  );
  const onConflict =
    mode === 'replace'
      ? Prisma.sql`"value" = EXCLUDED."value"`
      : Prisma.sql`"value" = "platform_metric_daily"."value" + EXCLUDED."value"`;
  return Prisma.sql`
    INSERT INTO "platform_metric_daily" ("day", "source", "metric", "dimension", "value", "updatedAt")
    VALUES ${values}
    ON CONFLICT ("day", "source", "metric", "dimension")
    DO UPDATE SET ${onConflict}, "updatedAt" = now()`;
}
