/**
 * Chained routes charge the plan commission once (product owner, 2026-12-07:
 * "a quote that goes through several bridges must not charge Cosmos's
 * commission several times"). The first leg of a route pays it; every later
 * leg names that leg in `routeAfter` and charges none, once this module has
 * checked that it really continues it.
 */

/** The legs that pay for the route: a Stellar swap, or a cross-chain swap the USDT0 bridge feeds. */
export const ROUTE_ANCHOR_KINDS = ['swap', 'cross-chain-swap'] as const;
export type RouteAnchorKind = (typeof ROUTE_ANCHOR_KINDS)[number];

/** The legs that may continue one: the USDC bridge, the USDT0 bridge and the relay's cross-chain swap. */
export const ROUTE_LEG_KINDS = ['cctp', 'usdt0', 'cross-chain-swap'] as const;
export type RouteLegKind = (typeof ROUTE_LEG_KINDS)[number];

/**
 * Which earlier leg each kind of leg may continue. A Stellar swap into USDC is
 * continued by the USDC bridge; one into USDT0 by the USDT0 bridge and by the
 * cross-chain swap that bridge pays. A cross-chain swap is continued only by
 * the USDT0 bridge that pays its deposit address (a route whose first leg is
 * already USDT0 on Stellar pays at the cross-chain swap, opened before the
 * bridge).
 */
export const ROUTE_LEG_ANCHORS: Record<
  RouteLegKind,
  readonly RouteAnchorKind[]
> = {
  cctp: ['swap'],
  usdt0: ['swap', 'cross-chain-swap'],
  'cross-chain-swap': ['swap'],
};

/**
 * How long after the paying leg was created a later leg may still continue it.
 * The wallet builds the next leg seconds after the first one lands; thirty
 * minutes leaves room for a slow ledger read or a signature tried again, and
 * bounds how long a paid swap stays a pass for a free one.
 */
export const ROUTE_LEG_WINDOW_MS = 30 * 60_000;

/**
 * The precision amounts of different assets are compared at (Stellar has 7
 * decimals, USDT0 on the EVM side 6): enough for both, exact as a bigint.
 */
export const ROUTE_LEG_COMPARE_DECIMALS = 18;
