import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { ASSET_LABEL_SQL } from '@/analytics/analytics.service';
import { toCount } from '@/common/money';
import {
  MetricValuationService,
  type DayPricers,
} from '@/platform-metrics/metric-valuation.service';
import { usdValue } from '@/platform-metrics/metric-math';
import {
  assetLabel,
  valueAmounts,
  type AmountRow,
} from '@/platform-metrics/metric-valuation';
import {
  PlatformMetricSources,
  type MetricPoint,
} from '@/platform-metrics/platform-metric-sources';
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import { PricedRecordSource } from '@/platform-metrics/sources/priced-record-source';
import { PrismaService } from '@/prisma/prisma.service';

/** The statuses a payment intent's outcome is counted by, on the day it reached them. */
export const PAYMENT_OUTCOME_STATUSES = [
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
] as const;

/** One group of intents as the two queries below return it. */
export interface PaymentGroupRow {
  day: string;
  network: string;
  chain: string;
  /** The status reached that day; null for the creations. */
  status: string | null;
  asset: string;
  issuer: string | null;
  count: bigint | number;
  amount: string | null;
}

/**
 * Payment intents (`payment_intent`), by UTC day:
 *
 *   - `created` (`{network}:{chain}`) and `attempted_amount`, by the day they were
 *     created: every attempt, whatever became of it (product owner: an attempted
 *     payment counts as volume), with `attempted_usd` (mainnet, per `{chain}`);
 *   - `by_status` (`{network}:{chain}:{STATUS}`) for succeeded, failed, expired and
 *     cancelled, on the day the intent reached that status
 *     (`payment_intent_transition`), so a link paid a week after it was made counts
 *     on the day it was paid; `completed`, `completed_amount` and `completed_usd`
 *     are the succeeded ones;
 *   - amounts per `{network}:{chain}:{asset}`, and `unpriced` (mainnet groups with
 *     an amount no price covers).
 *
 * An intent with no amount (a link whose payer chooses it) counts, but adds no
 * amount.
 */
@Injectable()
export class PaymentsMetricSource extends PricedRecordSource {
  readonly key = METRIC_SOURCE.payments;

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
    const [created, outcomes] = await Promise.all([
      this.prisma.$queryRaw<PaymentGroupRow[]>(createdSql(from, to)),
      this.prisma.$queryRaw<PaymentGroupRow[]>(outcomesSql(from, to)),
    ]);
    return paymentPoints(created, outcomes, pricers);
  }
}

const AMOUNT_SQL = Prisma.raw(
  `SUM(CASE WHEN i."amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN i."amount"::numeric END)::text`,
);

function createdSql(from: string, to: string): Prisma.Sql {
  return Prisma.sql`
    SELECT to_char(i."createdAt"::date, 'YYYY-MM-DD') AS "day",
           i."network", i."chain", NULL::text AS "status",
           ${ASSET_LABEL_SQL} AS "asset", i."assetIssuer" AS "issuer",
           COUNT(*) AS "count", ${AMOUNT_SQL} AS "amount"
    FROM "payment_intent" i
    WHERE i."createdAt" >= ${from}::date AND i."createdAt" < ${to}::date + 1
    GROUP BY 1, 2, 3, 4, 5, 6`;
}

function outcomesSql(from: string, to: string): Prisma.Sql {
  return Prisma.sql`
    SELECT to_char(t."createdAt"::date, 'YYYY-MM-DD') AS "day",
           i."network", i."chain", t."toStatus"::text AS "status",
           ${ASSET_LABEL_SQL} AS "asset", i."assetIssuer" AS "issuer",
           COUNT(*) AS "count", ${AMOUNT_SQL} AS "amount"
    FROM "payment_intent_transition" t
    JOIN "payment_intent" i ON i."id" = t."intentId"
    WHERE t."createdAt" >= ${from}::date AND t."createdAt" < ${to}::date + 1
      AND t."toStatus"::text IN (${Prisma.join([...PAYMENT_OUTCOME_STATUSES])})
    GROUP BY 1, 2, 3, 4, 5, 6`;
}

/**
 * The figures of both queries. Pure: the spec pins what is counted where, and
 * that test-network amounts are stored but never valued.
 */
export function paymentPoints(
  created: readonly PaymentGroupRow[],
  outcomes: readonly PaymentGroupRow[],
  pricers: Pick<DayPricers, 'pricerFor'>,
): MetricPoint[] {
  const points: MetricPoint[] = [];
  const add = (
    day: string,
    metric: string,
    dimension: string,
    value: number | string,
  ) => points.push({ day, metric, dimension, value });

  for (const row of created) {
    add(row.day, 'created', `${row.network}:${row.chain}`, toCount(row.count));
  }
  for (const row of outcomes) {
    const dimension = `${row.network}:${row.chain}:${row.status}`;
    add(row.day, 'by_status', dimension, toCount(row.count));
    if (row.status === 'SUCCEEDED') {
      add(
        row.day,
        'completed',
        `${row.network}:${row.chain}`,
        toCount(row.count),
      );
    }
  }
  const sides = [
    { rows: created, side: 'attempted' },
    {
      rows: outcomes.filter((r) => r.status === 'SUCCEEDED'),
      side: 'completed',
    },
  ] as const;
  for (const { rows, side } of sides) {
    for (const row of rows) {
      if (row.amount === null) continue;
      const pricer = pricers.pricerFor(row.day);
      const asset: AmountRow = {
        chain: row.chain,
        asset: row.asset,
        issuer: row.issuer,
        amount: row.amount,
        count: toCount(row.count),
      };
      const label = assetLabel(asset, row.network, pricer);
      add(
        row.day,
        `${side}_amount`,
        `${row.network}:${row.chain}:${label}`,
        row.amount,
      );
      if (row.network !== 'public') continue;
      const { usd, unpriced } = valueAmounts([asset], pricer);
      add(row.day, `${side}_usd`, row.chain, usdValue(usd));
      if (unpriced > 0) add(row.day, 'unpriced', side, unpriced);
    }
  }
  return points;
}
