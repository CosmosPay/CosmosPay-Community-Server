import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { toCount } from '@/common/money';
import {
  PlatformMetricSources,
  type MetricPoint,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import { RecordSource } from '@/platform-metrics/sources/record-source';
import { PrismaService } from '@/prisma/prisma.service';

/** Checkout sessions of one day, network and status as read at collection time. */
export interface CheckoutGroupRow {
  day: string;
  network: string;
  status: string;
  count: bigint | number;
}

/**
 * Hosted checkout sessions (`checkout_session`), by the day they were created:
 * `created` and `completed` per network, `by_status` per `{network}:{status}`.
 * The status is the one a session reads as (`statusOf`: an `open` session past
 * `expiresAt` is `expired`, stored or not). No amount: a session is paid through
 * a payment intent, whose value the payments already count.
 */
@Injectable()
export class CheckoutMetricSource extends RecordSource {
  readonly key = METRIC_SOURCE.checkout;

  constructor(
    private readonly prisma: PrismaService,
    registry: PlatformMetricSources,
  ) {
    super(registry);
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const rows = await this.prisma.$queryRaw<CheckoutGroupRow[]>(Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day", "network",
             CASE WHEN "status" = 'completed' THEN 'completed'
                  WHEN "status" = 'expired' OR "expiresAt" <= now() THEN 'expired'
                  ELSE 'open' END AS "status",
             COUNT(*) AS "count"
      FROM "checkout_session"
      WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
      GROUP BY 1, 2, 3`);
    return { points: checkoutPoints(rows), completedThrough: to };
  }
}

/** The figures of the grouped sessions. */
export function checkoutPoints(
  rows: readonly CheckoutGroupRow[],
): MetricPoint[] {
  return rows.flatMap((row) => {
    const count = toCount(row.count);
    const points: MetricPoint[] = [
      { day: row.day, metric: 'created', dimension: row.network, value: count },
      {
        day: row.day,
        metric: 'by_status',
        dimension: `${row.network}:${row.status}`,
        value: count,
      },
    ];
    if (row.status === 'completed') {
      points.push({
        day: row.day,
        metric: 'completed',
        dimension: row.network,
        value: count,
      });
    }
    return points;
  });
}
