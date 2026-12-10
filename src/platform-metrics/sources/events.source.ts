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
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import {
  boundedDimensionPoints,
  LogSource,
  type DayCountRow,
} from '@/platform-metrics/sources/log-source';
import { PrismaService } from '@/prisma/prisma.service';

/** Distinct devices and sessions of one day. */
export interface DistinctRow {
  day: string;
  devices: bigint | number;
  sessions: bigint | number;
}

/**
 * Client activity (`activity_event`, what the wallet and the apps report), by
 * the day it was received: `events` per type, `events_by_platform`,
 * `events_by_source`, and the day's distinct `devices` (the client's
 * anonymous distinct id) and `sessions`. Counts only: no id, address or IP
 * leaves the table.
 */
@Injectable()
export class EventsMetricSource extends LogSource {
  readonly key = METRIC_SOURCE.events;

  protected readonly log = 'activity_event';

  constructor(
    prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    registry: PlatformMetricSources,
  ) {
    super(prisma, registry);
  }

  protected retentionDays(): number {
    return this.config.get('requestLogRetention', { infer: true })
      .activityEventDays;
  }

  protected async collectComplete(
    from: string,
    to: string,
  ): Promise<SourceCollection> {
    const window = Prisma.sql`"createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1`;
    const grouped = (column: string) =>
      this.prisma.$queryRaw<DayCountRow[]>(Prisma.sql`
        SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
               ${Prisma.raw(`"${column}"`)} AS "dimension", COUNT(*) AS "count"
        FROM "activity_event" WHERE ${window}
        GROUP BY 1, 2`);
    const byType = await grouped('type');
    const byPlatform = await grouped('platform');
    const bySource = await grouped('source');
    const distinct = await this.prisma.$queryRaw<DistinctRow[]>(Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
             COUNT(DISTINCT "distinctId") AS "devices",
             COUNT(DISTINCT "sessionId") AS "sessions"
      FROM "activity_event" WHERE ${window}
      GROUP BY 1`);
    return {
      points: [
        ...boundedDimensionPoints('events', byType),
        ...boundedDimensionPoints('events_by_platform', byPlatform),
        ...boundedDimensionPoints('events_by_source', bySource),
        ...distinctPoints(distinct),
      ],
      completedThrough: to,
    };
  }
}

function distinctPoints(rows: readonly DistinctRow[]): MetricPoint[] {
  return rows.flatMap((row) => [
    {
      day: row.day,
      metric: 'devices',
      dimension: '',
      value: toCount(row.devices),
    },
    {
      day: row.day,
      metric: 'sessions',
      dimension: '',
      value: toCount(row.sessions),
    },
  ]);
}
