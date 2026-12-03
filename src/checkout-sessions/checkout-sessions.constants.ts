/**
 * Checkout sessions: one purchase a merchant asks to be paid, offered to the
 * buyer in every way the merchant can be paid, and reported back with one
 * webhook. The tunable values of `src/checkout-sessions/`.
 */

/**
 * A session's status: `open` until paid or past `expiresAt`, then
 * `completed` or `expired`. `expired` is not final: a payment that still
 * lands on the session's payment intent completes it (the money reached the
 * merchant, and the merchant has to know).
 */
export const CHECKOUT_SESSION_STATUSES = [
  'open',
  'completed',
  'expired',
] as const;
export type CheckoutSessionStatus = (typeof CHECKOUT_SESSION_STATUSES)[number];

/**
 * The ways a session can be paid, in the order a buyer is offered them.
 * `crypto` is the session's payment intent: any wallet on its chain, or any
 * token on another network through the intent's deposits. Every other method
 * is served by a native plugin that registers into `CheckoutMethods`, and is
 * offered only when that plugin is enabled and can charge the session:
 * `local_wallet` charges the session's local price (`localAmount`,
 * `localCurrency`) to the buyer's local wallet account, paid into the
 * merchant's own account at the same partner.
 */
export const CHECKOUT_METHODS = ['crypto', 'local_wallet'] as const;
export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number];

/** The methods a plugin serves: every one but the session's own `crypto`. */
export type PluginCheckoutMethod = Exclude<CheckoutMethod, 'crypto'>;

/**
 * The local currencies a session may be priced in, with the decimals each is
 * charged in (the Chilean and Colombian pesos have none at the partners that
 * charge them).
 */
export const CHECKOUT_LOCAL_CURRENCY_DECIMALS = {
  ARS: 2,
  BRL: 2,
  CLP: 0,
  COP: 0,
  MXN: 2,
  PEN: 2,
  UYU: 2,
} as const satisfies Record<string, number>;
export type CheckoutLocalCurrency =
  keyof typeof CHECKOUT_LOCAL_CURRENCY_DECIMALS;
export const CHECKOUT_LOCAL_CURRENCIES = Object.keys(
  CHECKOUT_LOCAL_CURRENCY_DECIMALS,
) as CheckoutLocalCurrency[];

/** The largest local price accepted: ten billion, in any of those currencies. */
export const CHECKOUT_LOCAL_AMOUNT_MAX_DIGITS = 10;

/** The shortest session a merchant may ask for: enough to open a wallet and pay. */
export const CHECKOUT_SESSION_MIN_MINUTES = 5;

/**
 * The longest one: a day. A session never outlives its payment intent either
 * (`PAYMENT_INTENT_TTL_SECONDS`), so it is capped at the intent's `expiresAt`
 * too, and that is also its default.
 */
export const CHECKOUT_SESSION_MAX_MINUTES = 24 * 60;

/** The merchant's own id for the purchase (an order id): echoed, never interpreted. */
export const CHECKOUT_REFERENCE_MAX = 128;

/** A line the buyer reads on the page ("Orden 1234"). */
export const CHECKOUT_DESCRIPTION_MAX = 100;

/** Where the page sends the buyer after paying, or when they give up. */
export const CHECKOUT_URL_MAX = 2048;

/** The longest `Idempotency-Key` kept. */
export const CHECKOUT_IDEMPOTENCY_KEY_MAX = 128;

/** Chains whose payment link carries a message (`msg`): SEP-7 and Solana Pay. An EIP-681 link has none. */
export const CHECKOUT_MSG_CHAINS: readonly string[] = ['stellar', 'solana'];

/**
 * How long after `expiresAt` the sweeper still looks for a late payment on a
 * session's intent: past the intent's own lifetime nothing can land.
 */
export const CHECKOUT_LATE_PAYMENT_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

/** Rows a sweep reads per page, and at most per cycle. */
export const CHECKOUT_SWEEP_BATCH_SIZE = 100;
export const CHECKOUT_SWEEP_MAX_PER_CYCLE = 1000;

/** What a hosted checkout page may read without a key: a page polls every few seconds. */
export const CHECKOUT_PAGE_READ_RATE_LIMIT = {
  name: 'payment-links-checkout:read',
  limit: 60,
  windowMs: 60 * 1000,
};
