import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import {
  SERIES_SWAP_KINDS,
  type SeriesOutcome,
  type SeriesSwapKind,
} from '@/analytics/analytics.constants';
import { SWAP_SOURCES } from '@/analytics/analytics.service';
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
import { USDT0_ASSET_CODE, USDT0_ISSUER } from '@/usdt0/usdt0.constants';

/** How a kind of swap is named in a dimension. */
export const SWAP_KIND_LABELS: Record<SeriesSwapKind, string> = {
  dex: 'dex',
  chain: 'chain',
  crossChain: 'cross_chain',
  usdt0: 'usdt0',
};

/**
 * The side each kind sold, as the pricer reads it: the dashboard's
 * (`SWAP_SOURCES`), except USDT0, which is valued by its own code and issuer
 * (a dollar token on Stellar) rather than by a `USDT` symbol the market does not
 * list there.
 */
const SOLD: Record<SeriesSwapKind, string> = {
  dex: SWAP_SOURCES.dex.sold,
  chain: SWAP_SOURCES.chain.sold,
  crossChain: SWAP_SOURCES.crossChain.sold,
  usdt0: `'stellar' AS "chain", '${USDT0_ASSET_CODE}' AS "asset", '${USDT0_ISSUER}' AS "issuer", "amount" AS "amount"`,
};

/** Each kind's status table (`analytics.constants.ts`), by its label. */
const OUTCOMES: Record<
  string,
  Record<string, SeriesOutcome>
> = Object.fromEntries(
  SERIES_SWAP_KINDS.map((kind) => [
    SWAP_KIND_LABELS[kind],
    SWAP_SOURCES[kind].outcomes,
  ]),
);

/**
 * Every kind of swap the service builds, by the day it was created: Stellar
 * DEX swaps (`swap`), Solana and Monad swaps (`chain_swap`), swaps between
 * networks (`cross_chain_swap`) and USDT0 sent from Stellar (`usdt0_transfer`),
 * each with its current status. See `recordPoints` for the figures.
 */
@Injectable()
export class SwapsMetricSource extends PricedRecordSource {
  readonly key = METRIC_SOURCE.swaps;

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
      swapGroupsSql(from, to),
    );
    return recordPoints(
      rows,
      (kind, status) => OUTCOMES[kind]?.[status],
      pricers,
    );
  }
}

/** One branch per kind, its table and sold side spliced in from the constants above. */
function swapGroupsSql(from: string, to: string): Prisma.Sql {
  return Prisma.join(
    SERIES_SWAP_KINDS.map(
      (kind) => Prisma.sql`
        SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
               ${SWAP_KIND_LABELS[kind]}::text AS "kind", "network", "status",
               "chain", "asset", "issuer", COUNT(*) AS "count",
               SUM(CASE WHEN "amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN "amount"::numeric END)::text AS "amount"
        FROM (
          SELECT "createdAt", "network", "status"::text AS "status", ${Prisma.raw(SOLD[kind])}
          FROM ${Prisma.raw(`"${SWAP_SOURCES[kind].table}"`)}
          WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
        ) s
        GROUP BY 1, 2, 3, 4, 5, 6, 7`,
    ),
    ' UNION ALL ',
  );
}
