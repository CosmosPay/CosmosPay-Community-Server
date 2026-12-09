import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import {
  PlatformMetricSources,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import { USD_STABLE_SYMBOLS } from '@/platform-metrics/platform-metrics.constants';
import {
  statusGroupPoints,
  type StatusGroupRow,
} from '@/platform-metrics/sources/record-points';
import { RecordSource } from '@/platform-metrics/sources/record-source';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * The `eldorado` plugin's share of the platform metrics (`p2p_ramps`): P2P
 * purchases and sales by the day they were opened, side (`buy`, `sell`) and
 * status (`COMPLETED` once the marketplace reported the delivery, else its last
 * order status, `OPEN` before any). Valued on the token side when the token is
 * a dollar one: a sale's `amount`, a purchase's delivered amount (its estimate
 * until delivered). A purchase's `amount` is local money and is never summed.
 */
@Injectable()
export class P2pRampsMetricSource extends RecordSource {
  readonly key = 'p2p_ramps';

  constructor(
    private readonly prisma: PrismaService,
    registry: PlatformMetricSources,
  ) {
    super(registry);
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const rows = await this.prisma.$queryRaw<StatusGroupRow[]>(Prisma.sql`
      SELECT "day", "network", "kind", "status", COUNT(*) AS "count",
             "status" = 'COMPLETED' AS "completed",
             SUM(CASE WHEN "dollar" AND "tokens" ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN "tokens"::numeric END)::text AS "usd"
      FROM (
        SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day", "network",
               "side" AS "kind",
               CASE WHEN "completedAt" IS NOT NULL THEN 'COMPLETED'
                    ELSE upper(COALESCE("providerStatus", 'OPEN')) END AS "status",
               upper("token") IN (${Prisma.join([...USD_STABLE_SYMBOLS])}) AS "dollar",
               CASE WHEN "side" = 'sell' THEN "amount"
                    ELSE COALESCE("deliveredAmount", "estimatedAmountOut", '') END AS "tokens"
        FROM "p2p_ramp_session"
        WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
      ) s
      GROUP BY 1, 2, 3, 4`);
    return { points: statusGroupPoints(rows), completedThrough: to };
  }
}
