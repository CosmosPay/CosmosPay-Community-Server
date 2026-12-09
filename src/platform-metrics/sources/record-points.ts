import type { SeriesOutcome } from '@/analytics/analytics.constants';
import { toCount } from '@/common/money';
import type { DayPricers } from '@/platform-metrics/metric-valuation.service';
import { usdValue } from '@/platform-metrics/metric-math';
import { valueAmounts } from '@/platform-metrics/metric-valuation';
import type { MetricPoint } from '@/platform-metrics/platform-metric-sources';
import { REPORTED_DIMENSION_RE } from '@/platform-metrics/platform-metrics.constants';

/**
 * Records grouped by the day they were created, the kind of record, network
 * and CURRENT status, with the side they sold as the pricer reads an asset.
 */
export interface RecordGroupRow {
  day: string;
  kind: string;
  network: string;
  status: string;
  chain: string;
  asset: string;
  issuer: string | null;
  count: bigint | number;
  /** `SUM(...)::text` of the sold amount; null when none was summed. */
  amount: string | null;
  /**
   * False for a row that values a second asset of records already counted (a
   * liquidity deposit's other reserve): its value is added, its count is not.
   */
  counted?: boolean;
}

/**
 * The figures of records counted by creation day and current status (swaps,
 * liquidity operations): `created` and `completed` (`{network}:{kind}`),
 * `by_status` (`{network}:{kind}:{status}`), and on mainnet `attempted_usd` (any
 * status) and `completed_usd` (the succeeded ones) per `{kind}`, with `unpriced`.
 * Every status maps to an outcome through the module's own table (`outcomeOf`),
 * never a guess at its name. The rows' days are recomputed for a week, so a swap
 * that settles after the day it was made is counted settled.
 */
export function recordPoints(
  rows: readonly RecordGroupRow[],
  outcomeOf: (kind: string, status: string) => SeriesOutcome | undefined,
  pricers: Pick<DayPricers, 'pricerFor'>,
): MetricPoint[] {
  const points: MetricPoint[] = [];
  const add = (
    day: string,
    metric: string,
    dimension: string,
    value: number | string,
  ) => points.push({ day, metric, dimension, value });

  for (const row of rows) {
    const status = REPORTED_DIMENSION_RE.test(row.status)
      ? row.status
      : 'other';
    const succeeded = outcomeOf(row.kind, row.status) === 'succeeded';
    const count = toCount(row.count);
    if (row.counted !== false) {
      add(row.day, 'created', `${row.network}:${row.kind}`, count);
      add(row.day, 'by_status', `${row.network}:${row.kind}:${status}`, count);
      if (succeeded)
        add(row.day, 'completed', `${row.network}:${row.kind}`, count);
    }
    if (row.network !== 'public' || row.amount === null) continue;
    const { usd, unpriced } = valueAmounts(
      [
        {
          chain: row.chain,
          asset: row.asset,
          issuer: row.issuer,
          amount: row.amount,
          count,
        },
      ],
      pricers.pricerFor(row.day),
    );
    add(row.day, 'attempted_usd', row.kind, usdValue(usd));
    if (unpriced > 0) add(row.day, 'unpriced', 'attempted', unpriced);
    if (!succeeded) continue;
    add(row.day, 'completed_usd', row.kind, usdValue(usd));
    if (unpriced > 0) add(row.day, 'unpriced', 'completed', unpriced);
  }
  return points;
}

/**
 * Records of one day, network, kind and status whose amounts are dollars
 * already (stablecoins, a fiat partner's dollar minor units), as a native
 * plugin's source groups them.
 */
export interface StatusGroupRow {
  day: string;
  network: string;
  kind: string;
  status: string;
  count: bigint | number;
  /** Whether that status is a completed record. */
  completed: boolean;
  /**
   * The group's value in USD (an exact decimal string), mainnet rows only; null
   * when the group has no amount or its asset is not a dollar token.
   */
  usd: string | null;
}

/**
 * The figures of `StatusGroupRow`s, named as `recordPoints` names them, so the
 * summary reads a plugin's records exactly as the core's: `created`,
 * `completed`, `by_status` per `{network}:{kind}[:{status}]`, and on mainnet
 * `attempted_usd` and `completed_usd` per kind.
 */
export function statusGroupPoints(
  rows: readonly StatusGroupRow[],
): MetricPoint[] {
  const points: MetricPoint[] = [];
  for (const row of rows) {
    const status = REPORTED_DIMENSION_RE.test(row.status)
      ? row.status
      : 'other';
    const count = toCount(row.count);
    const base = `${row.network}:${row.kind}`;
    points.push(
      { day: row.day, metric: 'created', dimension: base, value: count },
      {
        day: row.day,
        metric: 'by_status',
        dimension: `${base}:${status}`,
        value: count,
      },
    );
    if (row.completed) {
      points.push({
        day: row.day,
        metric: 'completed',
        dimension: base,
        value: count,
      });
    }
    if (row.network !== 'public' || row.usd === null) continue;
    points.push({
      day: row.day,
      metric: 'attempted_usd',
      dimension: row.kind,
      value: row.usd,
    });
    if (row.completed) {
      points.push({
        day: row.day,
        metric: 'completed_usd',
        dimension: row.kind,
        value: row.usd,
      });
    }
  }
  return points;
}
