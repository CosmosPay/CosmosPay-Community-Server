import type { CrossChainSwap, Swap } from '@generated/prisma/client';
import { parseUnits } from '@/chains/units';
import {
  ROUTE_LEG_ANCHORS,
  ROUTE_LEG_COMPARE_DECIMALS,
  ROUTE_LEG_WINDOW_MS,
  type RouteAnchorKind,
  type RouteLegKind,
} from '@/route-legs/route-legs.constants';
import {
  USDT0_ASSET_CODE,
  USDT0_ISSUER,
  USDT0_ROUTES,
  type Usdt0ChainId,
} from '@/usdt0/usdt0.constants';

/**
 * The rules that decide whether a leg continues the leg it names, as pure
 * functions over the rows: every one answers the reason it refuses, or null.
 * `RouteLegsService` loads the rows (by consumer and network) and applies them.
 */

/** A Stellar asset by code and issuer, as a swap stores its destination. */
export interface RouteLegAsset {
  code: string;
  issuer: string;
}

/** USDT0 on Stellar: what the USDT0 bridge sends and the relay's first leg buys. */
export const STELLAR_USDT0: RouteLegAsset = {
  code: USDT0_ASSET_CODE,
  issuer: USDT0_ISSUER,
};

/** The leg about to be built, as its anchor must match it. */
export interface RouteLegRequest {
  kind: RouteLegKind;
  /** The Stellar account that signs it (the bridges); null for a cross-chain swap. */
  source: string | null;
  /** The Stellar asset whose arrival it spends: USDC for the USDC bridge, USDT0 for the rest. */
  asset: RouteLegAsset;
  /** What it sends (a bridge) or what is deposited (a cross-chain swap), as a decimal. */
  amount: string;
  /** For the USDT0 bridge: the network it pays on and the address it pays. */
  delivery?: { chain: string; recipient: string };
}

export type SwapAnchor = Pick<
  Swap,
  | 'status'
  | 'destination'
  | 'destAsset'
  | 'destAssetIssuer'
  | 'destEstimated'
  | 'feeAmount'
  | 'createdAt'
>;

export type CrossChainAnchor = Pick<
  CrossChainSwap,
  | 'status'
  | 'originChain'
  | 'depositAddress'
  | 'depositMemo'
  | 'amountIn'
  | 'feeAmount'
  | 'expiresAt'
  | 'createdAt'
>;

/** Why this kind of leg cannot continue that kind of anchor, or null. */
export function anchorKindRefusal(
  leg: RouteLegKind,
  anchor: RouteAnchorKind,
): string | null {
  return ROUTE_LEG_ANCHORS[leg].includes(anchor)
    ? null
    : `routeAfter.kind "${anchor}" is not a leg this one continues (it takes ${ROUTE_LEG_ANCHORS[
        leg
      ]
        .map((k) => `"${k}"`)
        .join(' or ')}).`;
}

/**
 * `a <= b` for two decimal strings of any precision up to
 * {@link ROUTE_LEG_COMPARE_DECIMALS}; false for anything that is not one.
 */
export function decimalAtMost(a: string, b: string): boolean {
  try {
    return (
      parseUnits(a, ROUTE_LEG_COMPARE_DECIMALS) <=
      parseUnits(b, ROUTE_LEG_COMPARE_DECIMALS)
    );
  } catch {
    return false;
  }
}

/** Whether a decimal string is above zero; false for anything that is not one. */
export function decimalPositive(a: string): boolean {
  try {
    return parseUnits(a, ROUTE_LEG_COMPARE_DECIMALS) > 0n;
  } catch {
    return false;
  }
}

function pastWindow(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() > ROUTE_LEG_WINDOW_MS;
}

/**
 * Why a Stellar swap does not pay for `leg`, or null when it does: it reached
 * the ledger, inside the window, charging a commission, into the asset the leg
 * spends, credited to the account that signs the leg, for at least what the
 * leg spends (its quote: the wallet bridges what arrived, capped at it).
 */
export function swapAnchorRefusal(
  swap: SwapAnchor,
  leg: RouteLegRequest,
  now: Date,
): string | null {
  if (swap.status !== 'SUCCEEDED') {
    return 'The swap routeAfter names has not succeeded on the ledger.';
  }
  if (pastWindow(swap.createdAt, now)) {
    return 'The swap routeAfter names is too old to continue: build this leg on its own.';
  }
  if (!decimalPositive(swap.feeAmount)) {
    return 'The swap routeAfter names charged no commission, so this leg pays its own.';
  }
  if (
    swap.destAsset !== leg.asset.code ||
    swap.destAssetIssuer !== leg.asset.issuer
  ) {
    return `The swap routeAfter names did not buy ${leg.asset.code}, which this leg sends.`;
  }
  if (leg.source !== null && swap.destination !== leg.source) {
    return 'The swap routeAfter names credited another account than the source of this leg.';
  }
  if (!decimalAtMost(leg.amount, swap.destEstimated)) {
    return `This leg sends more than the swap routeAfter names delivered (${swap.destEstimated} ${leg.asset.code}).`;
  }
  return null;
}

/**
 * Why a cross-chain swap does not pay for `leg`, or null when it does: still
 * waiting for its deposit, inside the window, charging a commission, and the
 * leg is the USDT0 bridge paying exactly its deposit address on its origin
 * network. What the bridge delivers is checked once it is priced
 * ({@link deliveryRefusal}).
 */
export function crossChainAnchorRefusal(
  swap: CrossChainAnchor,
  leg: RouteLegRequest,
  now: Date,
): string | null {
  if (swap.status !== 'AWAITING_DEPOSIT' || swap.expiresAt <= now) {
    return 'The cross-chain swap routeAfter names no longer takes a deposit.';
  }
  if (pastWindow(swap.createdAt, now)) {
    return 'The cross-chain swap routeAfter names is too old to continue: build this leg on its own.';
  }
  if (!decimalPositive(swap.feeAmount)) {
    return 'The cross-chain swap routeAfter names charged no commission, so this leg pays its own.';
  }
  if (
    !leg.delivery ||
    leg.delivery.chain !== swap.originChain ||
    leg.delivery.recipient.toLowerCase() !==
      swap.depositAddress.toLowerCase() ||
    swap.depositMemo
  ) {
    return 'This leg does not pay the deposit address of the cross-chain swap routeAfter names.';
  }
  return null;
}

/** Why the bridge would deliver more than the cross-chain swap it pays takes, or null. */
export function deliveryRefusal(
  received: string,
  swap: Pick<CrossChainSwap, 'amountIn'>,
): string | null {
  return decimalAtMost(received, swap.amountIn)
    ? null
    : `This leg delivers more than the cross-chain swap routeAfter names takes (${swap.amountIn}).`;
}

/** Another leg waived after the same anchor, as `route_leg` keeps it. */
export interface RouteLegSibling {
  legKind: string;
  /** The built transaction's hash, or the cross-chain swap's deposit address. */
  legRef: string;
}

/**
 * Why `leg` cannot join the legs already waived after the same swap, or null.
 * One swap into USDT0 waives two legs of the relay, the USDT0 bridge and the
 * cross-chain swap from where it lands, and they are one route only when the
 * bridge pays that swap's deposit address. The cross-chain leg is opened first
 * (its deposit is where the bridge pays), so a bridge after it must pay it, and
 * a cross-chain leg opened after the bridge cannot be what the bridge paid.
 * Otherwise one paid swap would waive two unrelated legs.
 */
export function siblingRefusal(
  leg: RouteLegKind,
  recipient: string | null,
  siblings: readonly RouteLegSibling[],
): string | null {
  if (
    leg === 'cross-chain-swap' &&
    siblings.some((s) => s.legKind === 'usdt0')
  ) {
    return 'The USDT0 bridge already continued the swap routeAfter names, so a cross-chain swap opened after it pays its own commission.';
  }
  if (leg === 'usdt0') {
    const last = siblings.find((s) => s.legKind === 'cross-chain-swap');
    if (
      last &&
      (recipient === null ||
        recipient.toLowerCase() !== last.legRef.toLowerCase())
    ) {
      return 'A cross-chain swap already continued the swap routeAfter names: the USDT0 bridge after it must pay its deposit address.';
    }
  }
  return null;
}

/**
 * The Stellar asset a cross-chain swap from `chain` selling `symbol` spends,
 * when it is a relay's last leg: what the USDT0 bridge delivers on one of its
 * networks (`receives`: USDT on Ethereum, USDT0 elsewhere; the cross-chain
 * route names a bridged legacy USDT apart, as `USDT`, on Optimism). Null when
 * it is not one, and then it continues nothing.
 */
export function relayLegAsset(
  chain: string,
  symbol: string,
): RouteLegAsset | null {
  return Object.hasOwn(USDT0_ROUTES, chain) &&
    USDT0_ROUTES[chain as Usdt0ChainId].receives === symbol.toUpperCase()
    ? STELLAR_USDT0
    : null;
}
