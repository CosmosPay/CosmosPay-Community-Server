import type { RateLimitPolicy } from '@/common/decorators/rate-limit.decorator';

/**
 * Tuning knobs for wallet apps: a developer's app that signs its own users in
 * through this service's wallet sign-in. Behaviour lives in
 * `wallet-apps.service.ts`, the rules that decide things in `wallet-app-rules.ts`
 * and `wallet-app-identity.ts`.
 */

// --- Realms ----------------------------------------------------------------

/**
 * The realm of the Cosmos Pay Wallet's own accounts, handshakes and codes.
 *
 * Every sign-in row carries a realm: this one, or the id of the app it was opened
 * for. Accounts are unique per realm and email, so one mailbox can hold a Cosmos
 * Pay Wallet account and a separate account in each isolated app, and none of them
 * can see another's backups. App ids start with `WALLET_APP_ID_PREFIX`, which this
 * value does not, so the two can never collide.
 */
export const COSMOS_REALM = 'cosmos';

/** Every app id starts with this, so an id reads as what it is in a log line. */
export const WALLET_APP_ID_PREFIX = 'app_';

/** Random bytes in an app id after the prefix (hex), enough to never collide. */
export const WALLET_APP_ID_BYTES = 12;

/** The shape of an app id, checked before any lookup. */
export const WALLET_APP_ID_RE = /^app_[0-9a-f]{24}$/;

// --- Registry --------------------------------------------------------------

/**
 * The sign-in methods an app may offer its users (product owner, 2026-12-06:
 * Google, GitHub, email, X and Discord in the first version).
 *
 * Each is offered where this deployment has it: an Authentik source with that
 * slug (`WALLET_AUTH_OIDC_SOURCES`), or, for `email`, the emailed code; Google and
 * GitHub also through the app's own OAuth client (`WALLET_APP_OAUTH_METHODS`), which
 * replaces the deployment's. So an app can list `x` before the operator adds the X
 * source, and its users see the button the day it exists.
 */
export const WALLET_APP_METHODS = [
  'google',
  'github',
  'email',
  'x',
  'discord',
] as const;

export type WalletAppMethod = (typeof WALLET_APP_METHODS)[number];

/** How an app's users hold their wallet, as the API spells it. */
export const WALLET_APP_MODES = ['shared', 'isolated'] as const;
export type WalletAppModeWire = (typeof WALLET_APP_MODES)[number];

/** Disabled keeps the users and their backups; deleting the app removes them. */
export const WALLET_APP_STATUSES = ['active', 'disabled'] as const;
export type WalletAppStatusWire = (typeof WALLET_APP_STATUSES)[number];

/**
 * Apps per organization. A row is cheap, but each one is a sign-in brand this
 * service sends codes under; an organization that needs more asks.
 */
export const WALLET_APP_MAX_PER_ORG = 20;

/** The longest app name: it goes into the subject of a sign-in email. */
export const WALLET_APP_NAME_MAX_CHARS = 60;

/**
 * The longest logo URL kept. The developer platform shows it; the sign-in code email
 * shows it only from a domain that proved it belongs to the app (`mailableLogoUrl`).
 */
export const WALLET_APP_LOGO_URL_MAX_CHARS = 500;

/**
 * Where a logo's domain proves the app is its own: a JSON file at this path on the
 * logo's origin, naming the app's id in `walletApps`
 * (`{ "walletApps": ["app_…"] }`). Nobody reviews an isolated app, and its code
 * email goes out under Cosmos Pay's domain, so a logo is mailed only from a domain
 * whose owner published this (product owner, 2026-12-16). An origin in
 * `allowedOrigins` proves nothing: a developer may type any domain there.
 */
export const WALLET_APP_LOGO_PROOF_PATH = '/.well-known/cosmos-pay.json';

/** How long reading the proof may take, connect and read together. A save waits for it. */
export const WALLET_APP_LOGO_PROOF_TIMEOUT_MS = 5_000;

/** The largest proof file read. A real one is a few hundred bytes. */
export const WALLET_APP_LOGO_PROOF_MAX_BYTES = 16 * 1024;

/** Origins per app. A product with more front ends than this has a wildcard problem. */
export const WALLET_APP_MAX_ORIGINS = 20;

/** Return URLs per app, the same bound as origins. */
export const WALLET_APP_MAX_RETURN_URLS = 20;

/** The longest origin accepted: `https://` plus a hostname and a port. */
export const WALLET_APP_ORIGIN_MAX_CHARS = 200;

/**
 * Hosts an app may list over plain `http`, so a developer can try the sign-in from
 * a dev server. Anything else must be `https`: an origin is what tells this service
 * which page is asking, and over `http` anyone on the path can be that page.
 */
export const WALLET_APP_LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
]);

/** The window `users.active30d` counts over on an app's own read. */
export const WALLET_APP_ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

// --- Identity tokens -------------------------------------------------------

/**
 * How long an app's identity token is good for, in seconds.
 *
 * It is a bearer credential the developer's backend accepts with no call to this
 * service, so it cannot be revoked: an hour bounds what a leaked one is worth. The
 * device renews it with `POST /v1/wallet/auth/token`, signed by the wallet's key,
 * so a user is never sent through the email again just because an hour passed.
 */
export const WALLET_APP_IDENTITY_TOKEN_TTL_S = 60 * 60;

/**
 * Where an app's key set is served, relative to `WALLET_AUTH_PUBLIC_BASE_URL`,
 * followed by the app id. A prefix of its own, outside the registry's paths, so
 * the gateway can open it without a key (one prefix route) and open nothing else.
 */
export const WALLET_APP_JWKS_PATH_PREFIX = '/v1/wallet-apps/jwks/';

/**
 * Associated data context for an app key's sealed seed, with the app id and the
 * kid after it: a seed copied to another row, or another app, does not open.
 */
export const WALLET_APP_KEY_SEAL_CONTEXT = 'wallet-app-key';

/**
 * How long a backend may cache the key set (`Cache-Control: max-age`). Short
 * enough that a rotation reaches every backend within the hour a token lives.
 */
export const WALLET_APP_JWKS_MAX_AGE_S = 10 * 60;

/**
 * How long a retired key stays in its app's key set: a token it signed lives an
 * hour, and a backend may hold the key set this long before it fetches it again.
 * A rotation with `revokePrevious` drops the old keys at once instead, for a key
 * that leaked.
 */
export const WALLET_APP_KEY_RETIRED_GRACE_S =
  WALLET_APP_IDENTITY_TOKEN_TTL_S + WALLET_APP_JWKS_MAX_AGE_S;

// --- Shared app review -----------------------------------------------------

/**
 * Cosmos's review of a shared app, as the API spells it. Isolated apps have none
 * (`review: null`): their users' wallets exist only inside the app.
 */
export const WALLET_APP_REVIEWS = ['pending', 'approved', 'rejected'] as const;
export type WalletAppReviewWire = (typeof WALLET_APP_REVIEWS)[number];

/** The developer's request: long enough to say what the app is and why. */
export const WALLET_APP_REVIEW_REQUEST_MIN_CHARS = 20;
export const WALLET_APP_REVIEW_REQUEST_MAX_CHARS = 1000;

/** Cosmos's reason for a rejection. */
export const WALLET_APP_REVIEW_NOTE_MIN_CHARS = 5;
export const WALLET_APP_REVIEW_NOTE_MAX_CHARS = 1000;

// --- The app's own OAuth clients -------------------------------------------

/**
 * The methods an app may bring its own OAuth client for, so the provider's screen
 * shows the app's name: each client becomes an Authentik source of the app's own and
 * replaces the deployment's source for that method (product owner, 2026-12-06: Cosmos's
 * sign-in by default, a client of its own optional). The others (email, X, Discord)
 * are always the deployment's.
 */
export const WALLET_APP_OAUTH_METHODS = ['google', 'github'] as const;
export type WalletAppOAuthMethod = (typeof WALLET_APP_OAUTH_METHODS)[number];

/** How a provider is named on a sign-in button and in Authentik. */
export const WALLET_APP_OAUTH_METHOD_LABELS: Record<
  WalletAppOAuthMethod,
  string
> = {
  google: 'Google',
  github: 'GitHub',
};

/** An app source's slug: this prefix, the app id's hex and the method. */
export const WALLET_APP_SOURCE_SLUG_PREFIX = 'wa-';

/** The longest client id and secret accepted (Google's and GitHub's are far shorter). */
export const WALLET_APP_OAUTH_CLIENT_ID_MAX_CHARS = 200;
export const WALLET_APP_OAUTH_CLIENT_SECRET_MAX_CHARS = 500;

/** Authentik's API, under the issuer's origin. */
export const AUTHENTIK_API_PATH = '/api/v3';

/** Where a provider sends the browser back to an Authentik OAuth source. */
export const AUTHENTIK_SOURCE_CALLBACK_PATH = '/source/oauth/callback/';

/**
 * The flows an app source signs people in and enrolls them with: Authentik's own
 * defaults, the ones the deployment's Google and GitHub sources use
 * (`deploy/authentik/wallet-sign-in.yaml`).
 */
export const AUTHENTIK_SOURCE_AUTHENTICATION_FLOW =
  'default-source-authentication';
export const AUTHENTIK_SOURCE_ENROLLMENT_FLOW = 'default-source-enrollment';

/**
 * The logout stage every wallet source flow runs first, shared by all of them
 * (`deploy/authentik/wallet-sign-in.yaml` creates it for the deployment's own
 * Google and GitHub flows). Authentik LINKS the account a source returns to
 * whoever the browser is signed in as, so a flow that started signed in would
 * hand the app that person's identity, or answer 500 when they already have an
 * account of that source linked. Never deleted with an app: other flows use it.
 */
export const AUTHENTIK_SOURCE_LOGOUT_STAGE = 'cosmos-wallet-source-logout';

/** Where a source flow binds that stage: before its identification stage (10). */
export const AUTHENTIK_SOURCE_LOGOUT_ORDER = 0;
export const AUTHENTIK_SOURCE_IDENTIFICATION_ORDER = 10;

/** How long one call to Authentik's API may take. */
export const AUTHENTIK_API_TIMEOUT_MS = 10_000;

// --- Rate limits -----------------------------------------------------------

/**
 * `POST /v1/wallet/auth/token`: verifies a signature (real CPU, reachable with the
 * shared key) and is called once an hour per open tab in honest use.
 */
export const WALLET_APP_TOKEN_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-app-token',
  limit: 30,
  windowMs: 10 * 60 * 1000,
};

/** The key set: public and cheap, but read by every backend on every cold start. */
export const WALLET_APP_JWKS_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-app-jwks',
  limit: 120,
  windowMs: 60 * 1000,
};
