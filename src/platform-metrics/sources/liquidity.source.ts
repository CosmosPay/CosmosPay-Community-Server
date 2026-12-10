import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { LIQUIDITY_OPERATION_OUTCOMES } from '@/analytics/analytics.constants';
import {
  MetricValuationService,
  type DayPricers,
} from '@/platform-metrics/metric-valuation.service';
import {
  PlatformMetricSources,
  type MetricPoint,
} from '@/platform-metrics/platform-metric-sources';
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import { PricedRecordSource } from '@/platform-metrics/sources/priced-record-source';
import {
  recordPoints,
  type RecordGroupRow,
} from '@/platform-metrics/sources/record-points';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * Stellar liquidity pool deposits and withdrawals (`liquidity_pool_operation`),
 * by the day they were created, kind (`deposit`, `withdraw`) and current status.
 * Both reserves are valued: what a deposit really put in once it settled
 * (`settledAmount*`), else the amounts it was built with (a deposit's caps, a
 * withdrawal's minimums). The second reserve adds value, never a second count.
 */
@Injectable()
export class LiquidityMetricSource extends PricedRecordSource {
  readonly key = METRIC_SOURCE.liquidity;

  constructor(
    private readonly prisma: PrismaService,
    valuation: MetricValuationService,
    registry: PlatformMetricSources,
  ) {
    super(valuation, registry);
  }

  protected async points(
    from: string,
    to: string,
    pricers: DayPricers,
  ): Promise<MetricPoint[]> {
    const rows = await this.prisma.$queryRaw<RecordGroupRow[]>(
      liquidityGroupsSql(from, to),
    );
    return recordPoints(
      rows,
      (_kind, status) =>
        LIQUIDITY_OPERATION_OUTCOMES[
          status as keyof typeof LIQUIDITY_OPERATION_OUTCOMES
        ],
      pricers,
    );
  }
}

const RESERVE = (side: 'A' | 'B') =>
  Prisma.raw(`
    SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
           lower("kind"::text) AS "kind", "network", "status"::text AS "status",
           'stellar' AS "chain", "asset${side}" AS "asset", "asset${side}Issuer" AS "issuer",
           COUNT(*) AS "count",
           SUM(CASE WHEN COALESCE("settledAmount${side}", "amount${side}") ~ '^[0-9]+(\\.[0-9]+)?$'
                    THEN COALESCE("settledAmount${side}", "amount${side}")::numeric END)::text AS "amount",
           ${side === 'A'} AS "counted"
    FROM "liquidity_pool_operation"`);

function liquidityGroupsSql(from: string, to: string): Prisma.Sql {
  const window = Prisma.sql`
    WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
    GROUP BY 1, 2, 3, 4, 5, 6, 7`;
  return Prisma.sql`${RESERVE('A')} ${window} UNION ALL ${RESERVE('B')} ${window}`;
}
