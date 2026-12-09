import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@generated/prisma/client';
import type { AppConfig } from '@/config/configuration';
import { toCount } from '@/common/money';
import {
  PlatformMetricSources,
  type MetricPoint,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  CCTP_SUBMIT_PATH,
  METRIC_SOURCE,
} from '@/platform-metrics/platform-metrics.constants';
import {
  boundedDimensionPoints,
  LogSource,
  type DayCountRow,
} from '@/platform-metrics/sources/log-source';
import { PrismaService } from '@/prisma/prisma.service';

/** One day's distinct callers and relayed bridge transfers. */
export interface ApiDayRow {
  day: string;
  consumers: bigint | number;
  cctpSubmits: bigint | number;
}

/**
 * API traffic (`request_log`) by the day it was served, leaving out the
 * platform console's own calls (`internal`): `requests` per status class
 * (`2xx`..`5xx`), `requests_by_resource` (the first path segment after the
 * version: `payment-intents`, `swaps`), the day's distinct `consumers`, and
 * `cctp_submits`, the USDC bridge transfers relayed (that module keeps no table,
 * so its accepted submits are its only count). No consumer, IP or path beyond
 * its resource leaves the table.
 */
@Injectable()
export class ApiRequestsMetricSource extends LogSource {
  readonly key = METRIC_SOURCE.api;

  protected readonly log = 'request_log';

  constructor(
    prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    registry: PlatformMetricSources,
  ) {
    super(prisma, registry);
  }

  protected retentionDays(): number {
    return this.config.get('requestLogRetention', { infer: true })
      .retentionDays;
  }

  protected async collectComplete(
    from: string,
    to: string,
  ): Promise<SourceCollection> {
    const window = Prisma.sql`"internal" = false AND "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1`;
    const byStatus = await this.prisma.$queryRaw<DayCountRow[]>(Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
             (("statusCode" / 100)::text || 'xx') AS "dimension", COUNT(*) AS "count"
      FROM "request_log" WHERE ${window}
      GROUP BY 1, 2`);
    const byResource = await this.prisma.$queryRaw<DayCountRow[]>(Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
             NULLIF(split_part("path", '/', 3), '') AS "dimension", COUNT(*) AS "count"
      FROM "request_log" WHERE ${window}
      GROUP BY 1, 2`);
    const days = await this.prisma.$queryRaw<ApiDayRow[]>(Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
             COUNT(DISTINCT "consumer") AS "consumers",
             COUNT(*) FILTER (
               WHERE "method" = 'POST' AND "path" = ${CCTP_SUBMIT_PATH} AND "statusCode" < 400
             ) AS "cctpSubmits"
      FROM "request_log" WHERE ${window}
      GROUP BY 1`);
    return {
      points: [
        ...byStatus.map((row) => ({
          day: row.day,
          metric: 'requests',
          dimension: row.dimension ?? 'unknown',
          value: toCount(row.count),
        })),
        ...boundedDimensionPoints('requests_by_resource', byResource),
        ...apiDayPoints(days),
      ],
      completedThrough: to,
    };
  }
}

function apiDayPoints(rows: readonly ApiDayRow[]): MetricPoint[] {
  return rows.flatMap((row) => [
    {
      day: row.day,
      metric: 'consumers',
      dimension: '',
      value: toCount(row.consumers),
    },
    {
      day: row.day,
      metric: 'cctp_submits',
      dimension: '',
      value: toCount(row.cctpSubmits),
    },
  ]);
}
