import type { OnModuleInit } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { RETENTION_HOLD_MAX_DAYS } from '@/common/retention.constants';
import type { HeldLog } from '@/common/services/retention-holds';
import {
  addDays,
  dayOf,
  earlierDay,
  laterDay,
} from '@/platform-metrics/metric-day';
import type {
  PlatformMetricSource,
  PlatformMetricSources,
  SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  MAX_REPORTED_DIMENSIONS,
  PLATFORM_METRICS_START_DAY,
  REFRESH_DAYS,
  REPORTED_DIMENSION_RE,
} from '@/platform-metrics/platform-metrics.constants';
import type { MetricPoint } from '@/platform-metrics/platform-metric-sources';
import type { PrismaService } from '@/prisma/prisma.service';

/**
 * A source over one of the two pruned logs (`request_log`, `activity_event`).
 * Their rows are deleted `retentionDays` after they were written, so these
 * daily figures are the only lasting record of them:
 *
 *   - a day is computed once, right after it ends (`refreshDays` 0: a row's
 *     write time never changes), long before the prune can reach it, and the
 *     prune waits for a day this has not computed yet, by
 *     `RETENTION_HOLD_MAX_DAYS` at most (`PlatformMetricsRetentionHold`);
 *   - a day is computed only when the log provably holds it in FULL: it starts
 *     after the retention cutoff, or a row older than it survives (the prune
 *     deletes the oldest rows first, so what is left is everything from that row
 *     on). A day the prune cut into is skipped, never stored as if complete;
 *   - a retention of 0 keeps every row, so the backfill starts at the
 *     platform's start.
 */
export abstract class LogSource implements PlatformMetricSource, OnModuleInit {
  abstract readonly key: string;
  readonly refreshDays: number = REFRESH_DAYS.logs;

  /** The log this source reads, which is also the table's name. */
  protected abstract readonly log: HeldLog;

  constructor(
    protected readonly prisma: PrismaService,
    private readonly registry: PlatformMetricSources,
  ) {}

  /** Days the log keeps a row; 0 keeps every row. */
  protected abstract retentionDays(): number;

  /** The figures of `from`..`to`, every one of them a day the log holds in full. */
  protected abstract collectComplete(
    from: string,
    to: string,
  ): Promise<SourceCollection>;

  onModuleInit(): void {
    this.registry.register(this);
  }

  disabledReason(): string | null {
    return null;
  }

  firstDay(today: string): string {
    // As far back as a hold may have kept the log; `collect` skips what it did not.
    const days = this.retentionDays();
    return firstRetainedDay(
      today,
      days <= 0 ? 0 : days + RETENTION_HOLD_MAX_DAYS,
    );
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const first = await this.firstCompleteDay(from);
    if (first > to) return { points: [], completedThrough: to };
    return this.collectComplete(first, to);
  }

  /** The first day from `from` on that the log holds in full. */
  private async firstCompleteDay(from: string): Promise<string> {
    const days = this.retentionDays();
    if (days <= 0) return from;
    const kept = firstRetainedDay(dayOf(new Date()), days);
    if (from >= kept) return from;
    const rows = await this.prisma.$queryRaw<{ oldest: Date | null }[]>(
      Prisma.sql`SELECT MIN("createdAt") AS "oldest" FROM ${Prisma.raw(`"${this.log}"`)}`,
    );
    const oldest = rows[0]?.oldest ?? null;
    return laterDay(from, firstCompleteAfterPrune(kept, oldest));
  }
}

/**
 * The first day a pruned log holds in full: the day after its oldest surviving
 * row (every row from that one on survives), or the first day after the
 * retention cutoff, whichever is earlier.
 */
export function firstCompleteAfterPrune(
  kept: string,
  oldest: Date | null,
): string {
  if (oldest === null) return kept;
  return earlierDay(kept, addDays(dayOf(oldest), 1));
}

/** The oldest day a log pruned after `retentionDays` still holds in full. */
export function firstRetainedDay(today: string, retentionDays: number): string {
  if (retentionDays <= 0) return PLATFORM_METRICS_START_DAY;
  return laterDay(
    PLATFORM_METRICS_START_DAY,
    addDays(today, 1 - retentionDays),
  );
}

/** A count of one day and one dimension, as the log queries group them. */
export interface DayCountRow {
  day: string;
  dimension: string | null;
  count: bigint | number;
}

/**
 * Figures of a dimension a client or a caller chose (an event type, a path):
 * a value that is not a plain token counts as `other`, and per day only the
 * `MAX_REPORTED_DIMENSIONS` largest are kept by name, the rest summed into
 * `other`, so no one can grow the table by sending made-up values.
 */
export function boundedDimensionPoints(
  metric: string,
  rows: readonly DayCountRow[],
  empty = 'unknown',
): MetricPoint[] {
  const byDay = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const raw = row.dimension ?? empty;
    const dimension =
      raw === empty || REPORTED_DIMENSION_RE.test(raw) ? raw : 'other';
    const day = byDay.get(row.day) ?? new Map<string, number>();
    day.set(dimension, (day.get(dimension) ?? 0) + Number(row.count));
    byDay.set(row.day, day);
  }
  const points: MetricPoint[] = [];
  for (const [day, counts] of byDay) {
    const ranked = [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    let other = 0;
    ranked.forEach(([dimension, count], i) => {
      if (i < MAX_REPORTED_DIMENSIONS && dimension !== 'other') {
        points.push({ day, metric, dimension, value: count });
      } else {
        other += count;
      }
    });
    if (other > 0)
      points.push({ day, metric, dimension: 'other', value: other });
  }
  return points;
}
