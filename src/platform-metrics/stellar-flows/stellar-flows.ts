import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import { addValues, toScaled, usdValue } from '@/platform-metrics/metric-math';
import type { MetricPoint } from '@/platform-metrics/platform-metric-sources';
import { STELLAR_FLOWS_MIN_RECEIVED } from '@/platform-metrics/platform-metrics.constants';
import { USDT0_ASSET_CODE, USDT0_ISSUER } from '@/usdt0/usdt0.constants';

/**
 * Value moved on Stellar by Cosmos wallets, read from each wallet's operations
 * on Horizon. Pure: what a transfer is, which ones count and how a wallet's day
 * adds up are pinned by the spec without Horizon.
 */

/** The assets whose movements are valued: XLM, and Circle's USDC and USDT0 by code AND issuer. */
export type FlowAsset = 'XLM' | 'USDC' | 'USDT0';

const DOLLARS: Record<string, FlowAsset> = {
  [`${USDC_ASSET_CODE}:${USDC_ISSUER}`]: 'USDC',
  [`${USDT0_ASSET_CODE}:${USDT0_ISSUER}`]: 'USDT0',
};

/** The fields of a Horizon operation record this module reads. */
export interface HorizonOperation {
  id: string;
  paging_token: string;
  type: string;
  created_at: string;
  source_account?: string;
  transaction_successful?: boolean;
  // payment, path payments
  from?: string;
  to?: string;
  amount?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  source_amount?: string;
  source_asset_type?: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
  // create_account
  funder?: string;
  account?: string;
  starting_balance?: string;
  // create_claimable_balance ("native" or "CODE:ISSUER")
  asset?: string;
  claimants?: { destination?: string }[];
  // liquidity pools
  liquidity_pool_id?: string;
  reserves_deposited?: { asset?: string; amount?: string }[];
  reserves_received?: { asset?: string; amount?: string }[];
  // invoke_host_function
  asset_balance_changes?: {
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
    type?: string;
    from?: string;
    to?: string;
    amount?: string;
  }[];
}

/** Value leaving `from` for `to`; `asset` null when it is not one this module values. */
export interface Transfer {
  from: string;
  to: string;
  asset: FlowAsset | null;
  amount: string;
}

/** The valued asset a Horizon asset triple names, or null. */
export function flowAsset(
  type: string | undefined,
  code: string | undefined,
  issuer: string | undefined,
): FlowAsset | null {
  if (type === 'native') return 'XLM';
  return DOLLARS[`${code ?? ''}:${issuer ?? ''}`] ?? null;
}

/** The valued asset a canonical asset string names (`native`, `CODE:ISSUER`), or null. */
export function canonicalFlowAsset(
  asset: string | undefined,
): FlowAsset | null {
  if (asset === 'native') return 'XLM';
  return DOLLARS[asset ?? ''] ?? null;
}

/**
 * The transfers an operation makes. A path payment is counted on its source
 * side (what left the payer; the destination side only when the source asset is
 * not a valued one); a claimable balance when it is created, towards its first
 * claimant other than the creator (claiming it is the same value arriving, not
 * new value); a pool deposit or withdrawal per reserve, the pool being the other
 * side; a contract call per asset balance change it reports (transfers, mints,
 * burns and clawbacks).
 */
export function transfersOf(op: HorizonOperation): Transfer[] {
  switch (op.type) {
    case 'payment':
      return [
        transfer(
          op.from,
          op.to,
          flowAsset(op.asset_type, op.asset_code, op.asset_issuer),
          op.amount,
        ),
      ];
    case 'path_payment_strict_receive':
    case 'path_payment_strict_send': {
      const sold = flowAsset(
        op.source_asset_type,
        op.source_asset_code,
        op.source_asset_issuer,
      );
      if (sold) return [transfer(op.from, op.to, sold, op.source_amount)];
      return [
        transfer(
          op.from,
          op.to,
          flowAsset(op.asset_type, op.asset_code, op.asset_issuer),
          op.amount,
        ),
      ];
    }
    case 'create_account':
      return [transfer(op.funder, op.account, 'XLM', op.starting_balance)];
    case 'create_claimable_balance': {
      const source = op.source_account ?? '';
      const claimant =
        op.claimants?.find((c) => c.destination && c.destination !== source)
          ?.destination ?? source;
      return [
        transfer(source, claimant, canonicalFlowAsset(op.asset), op.amount),
      ];
    }
    case 'liquidity_pool_deposit':
      return (op.reserves_deposited ?? []).map((r) =>
        transfer(
          op.source_account,
          op.liquidity_pool_id,
          canonicalFlowAsset(r.asset),
          r.amount,
        ),
      );
    case 'liquidity_pool_withdraw':
      return (op.reserves_received ?? []).map((r) =>
        transfer(
          op.liquidity_pool_id,
          op.source_account,
          canonicalFlowAsset(r.asset),
          r.amount,
        ),
      );
    case 'invoke_host_function':
      return (op.asset_balance_changes ?? []).map((c) =>
        transfer(
          c.from,
          c.to,
          flowAsset(c.asset_type, c.asset_code, c.asset_issuer),
          c.amount,
        ),
      );
    default:
      return [];
  }
}

function transfer(
  from: string | undefined,
  to: string | undefined,
  asset: FlowAsset | null,
  amount: string | undefined,
): Transfer {
  return { from: from ?? '', to: to ?? '', asset, amount: amount ?? '0' };
}

/** What a wallet's scan knows about the rest of the set. */
export interface MemberDayContext {
  /** The wallet whose operations these are. */
  member: string;
  day: string;
  /** Whether an address is a Cosmos wallet (the set this run counts). */
  inSet(address: string): boolean;
  /**
   * Whether another wallet's scan already read past this operation (its cursor
   * is at or beyond `pagingToken`), whether or not it is still in the set: the
   * transfer was counted there, or skipped there for the same reason.
   */
  scannedPast(address: string, pagingToken: bigint): boolean;
  /** XLM's USD price of that day, or null when none is stored. */
  xlmPrice: number | null;
}

/**
 * The figures one wallet adds for one day, from its operations of that day:
 *
 *   - a transfer counts when this wallet is one of its ends, its amount is above
 *     0, its asset is valued, it did not come from outside the set below the
 *     dust floor (`STELLAR_FLOWS_MIN_RECEIVED`: address poisoning), and the
 *     other end, when it is a wallet of the set, has not counted it already;
 *     so a transfer between two Cosmos wallets counts once;
 *   - `usd_moved` (USDC and USDT0 at 1, XLM at the day's price), `moved_amount`
 *     per asset, `transfers`, and `operations` (those with a counted transfer);
 *   - `active_wallets` 1 when the wallet sent anything, or received a valued
 *     amount at or above the floor;
 *   - `unpriced`: XLM transfers of a day with no stored price.
 */
export function memberDayPoints(
  ops: readonly HorizonOperation[],
  ctx: MemberDayContext,
): MetricPoint[] {
  let usd = 0;
  let transfers = 0;
  let operations = 0;
  let unpriced = 0;
  let active = false;
  const moved = new Map<FlowAsset, string>();

  for (const op of ops) {
    if (op.transaction_successful === false) continue;
    const token = BigInt(op.paging_token);
    let counted = false;
    for (const t of transfersOf(op)) {
      const amount = toScaled(t.amount);
      if (amount <= 0n) continue;
      if (t.from !== ctx.member && t.to !== ctx.member) continue;
      if (t.from === ctx.member) active = true;
      if (t.asset === null) continue;
      if (
        !ctx.inSet(t.from) &&
        amount < toScaled(STELLAR_FLOWS_MIN_RECEIVED[t.asset])
      ) {
        continue;
      }
      if (t.to === ctx.member) active = true;
      const other = t.from === ctx.member ? t.to : t.from;
      if (other !== ctx.member && ctx.scannedPast(other, token)) continue;

      moved.set(t.asset, addValues(moved.get(t.asset) ?? '0', t.amount));
      transfers += 1;
      counted = true;
      const price = t.asset === 'XLM' ? ctx.xlmPrice : 1;
      if (price === null) unpriced += 1;
      else usd += Number(t.amount) * price;
    }
    if (counted) operations += 1;
  }

  const day = ctx.day;
  const points: MetricPoint[] = [];
  if (transfers > 0) {
    points.push(
      { day, metric: 'usd_moved', dimension: '', value: usdValue(usd) },
      { day, metric: 'transfers', dimension: '', value: transfers },
      { day, metric: 'operations', dimension: '', value: operations },
    );
    for (const [asset, amount] of moved) {
      points.push({
        day,
        metric: 'moved_amount',
        dimension: asset,
        value: amount,
      });
    }
  }
  if (unpriced > 0) {
    points.push({ day, metric: 'unpriced', dimension: '', value: unpriced });
  }
  if (active) {
    points.push({ day, metric: 'active_wallets', dimension: '', value: 1 });
  }
  return points;
}
