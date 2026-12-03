import type { CheckoutLocalCurrency } from '@/checkout-sessions/checkout-sessions.constants';

/**
 * The tunable values of the `mercadopago` native plugin: checkout sessions
 * paid from a local wallet account into the merchant's own account at the
 * local wallet partner, connected by OAuth.
 */

/** How long a merchant has to finish the partner's authorization page: its codes live 10 minutes. */
export const LOCAL_WALLET_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** The random `state` of an authorization, and its PKCE verifier (43 to 128 characters). */
export const LOCAL_WALLET_OAUTH_STATE_BYTES = 32;
export const LOCAL_WALLET_PKCE_VERIFIER_BYTES = 48;

/** The longest URL a merchant may be sent back to after connecting. */
export const LOCAL_WALLET_RETURN_URL_MAX = 2048;

/** HKDF purposes of what is sealed under `MERCADOPAGO_TOKEN_ENCRYPTION_KEY`: a box sealed for one never opens as the other. */
export const LOCAL_WALLET_TOKEN_PURPOSE = 'mercadopago-token v1';
export const LOCAL_WALLET_VERIFIER_PURPOSE = 'mercadopago-pkce-verifier v1';

/**
 * The partner's sites and the one currency each charges in: a connected
 * account is offered only for sessions priced in its site's currency.
 */
export const LOCAL_WALLET_SITE_CURRENCIES: Record<
  string,
  CheckoutLocalCurrency
> = {
  MLA: 'ARS',
  MLB: 'BRL',
  MLC: 'CLP',
  MCO: 'COP',
  MLM: 'MXN',
  MPE: 'PEN',
  MLU: 'UYU',
};

/** An access token lasts 180 days; refreshed once fewer than this many remain. */
export const LOCAL_WALLET_REFRESH_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

/** How often the refresher looks for tokens to refresh, and how many per cycle. */
export const LOCAL_WALLET_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const LOCAL_WALLET_REFRESH_BATCH = 50;

/**
 * How often the poller asks the partner about open checkouts (a notification
 * lost, or never signed), and the least time between two reads of one
 * checkout, whoever asks (the poller, or a notification: anyone can send one).
 */
export const LOCAL_WALLET_POLL_INTERVAL_MS = 30 * 1000;
export const LOCAL_WALLET_CHECK_MIN_INTERVAL_MS = 15 * 1000;
export const LOCAL_WALLET_POLL_BATCH = 50;

/**
 * How long after its session's deadline an open checkout is still read: the
 * partner's checkout closes at that deadline, but a payment begun just before
 * may be approved a moment after.
 */
export const LOCAL_WALLET_LATE_PAYMENT_WINDOW_MS = 60 * 60 * 1000;

/**
 * How long a withdrawn checkout is still read: one already being paid when
 * another method completed the session lands within minutes, as a duplicate
 * to refund.
 */
export const LOCAL_WALLET_WITHDRAWN_WATCH_MS = 15 * 60 * 1000;

/** The partner's answer time: an OAuth exchange or a checkout creation. */
export const LOCAL_WALLET_TIMEOUT_MS = 10 * 1000;

/** The most payments read for one checkout: one session, one buyer. */
export const LOCAL_WALLET_PAYMENT_SEARCH_LIMIT = 30;

/** The title of the charged item when the session has no description. */
export const LOCAL_WALLET_DEFAULT_ITEM_TITLE = 'Compra';

/** The longest title the partner shows. */
export const LOCAL_WALLET_ITEM_TITLE_MAX = 256;

/**
 * Budgets per client address of the keyless routes: the authorization
 * callback is one browser coming back, a notification is the partner
 * delivering (several per payment), and either may be forged by anyone.
 */
export const LOCAL_WALLET_CALLBACK_RATE_LIMIT = {
  name: 'payment-links-local-wallet:callback',
  limit: 30,
  windowMs: 60 * 1000,
};
export const LOCAL_WALLET_NOTIFICATION_RATE_LIMIT = {
  name: 'payment-links-local-wallet:notifications',
  limit: 300,
  windowMs: 60 * 1000,
};

/** The partner's signature headers on a notification. */
export const LOCAL_WALLET_SIGNATURE_HEADER = 'x-signature';
export const LOCAL_WALLET_REQUEST_ID_HEADER = 'x-request-id';

/** How far a signed notification's timestamp may be from now. */
export const LOCAL_WALLET_SIGNATURE_TOLERANCE_MS = 10 * 60 * 1000;
