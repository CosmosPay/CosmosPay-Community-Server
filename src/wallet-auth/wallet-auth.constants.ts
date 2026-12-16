import type { RateLimitPolicy } from '@/common/decorators/rate-limit.decorator';

/**
 * Tuning knobs for the wallet's own sign-in. Behaviour lives in
 * `wallet-auth.service.ts`, the rules that decide things in `wallet-auth-core.ts`.
 *
 * Every lifetime here was carried over from the developer platform's
 * `src/lib/wallet-auth-core.ts` along with the reasoning for it. A value changed
 * on one side and not the other is a sign-in that starts on one and cannot finish
 * on the other, for as long as both are serving.
 */

// --- Lifetimes -------------------------------------------------------------

/** A handshake is a person reading a consent screen: minutes, not hours. */
export const HANDSHAKE_TTL_MS = 10 * 60 * 1000;

/**
 * The one script the callback page runs: close the window the wallet opened for the
 * provider, so the person lands back on the wallet instead of on a page telling them to go
 * there. It carries nothing — no identity, no state, no URL — and the page's CSP allows
 * exactly these bytes by hash, nothing else.
 */
export const CALLBACK_CLOSE_SCRIPT = 'window.close();';

/**
 * The oldest Authentik login a wallet sign-in accepts, in seconds.
 *
 * Sent as `max_age` and checked again against the ID token's `auth_time`, so a
 * browser holding a session from earlier is made to log in again instead of
 * signing a wallet in as whoever that was. Not `prompt=login`: Authentik asks a
 * browser that arrived with NO session to log in a second time after the first,
 * and that second login through a Google/GitHub source dead-ends ("Flow does not
 * apply to current user"). Five minutes covers a first sign-in that also
 * enrolls — provider consent plus Authentik's username prompt.
 */
export const OIDC_MAX_AGE_S = 5 * 60;

/**
 * The longest `returnTo` a wallet may send. An app URL is a scheme and a short
 * path; anything near this is not one, and the column is stored per handshake.
 */
export const RETURN_URL_MAX_CHARS = 512;

/**
 * Where a person manages their second factors in Authentik — security keys and
 * passkeys, authenticator apps, recovery codes — relative to its origin. A second
 * factor is optional (the sign-in only offers one), so the wallet links here from
 * its settings (`mfaSettingsUrl` on `GET /v1/wallet/auth/providers`).
 *
 * The user interface rather than a setup flow on purpose: a setup flow answers
 * "Flow does not apply to current user" to a browser with no Authentik session,
 * while this page sends it through the login first and keeps the `#` route, so
 * the person lands on the MFA page either way.
 */
export const AUTHENTIK_MFA_SETTINGS_PATH =
  '/if/user/#/settings;{"page":"page-credentials"}';

/**
 * The Authentik flow that starts a wallet sign-in at ONE source (Google, GitHub…):
 * `{prefix}{source slug}`, e.g. `wallet-source-google`. Its only stage is an
 * identification stage with no user fields and that one source, which Authentik
 * answers by sending the browser straight to the source.
 * `deploy/authentik/wallet-sign-in.yaml` creates one per source.
 */
export const AUTHENTIK_SOURCE_FLOW_PREFIX = 'wallet-source-';

/** An Authentik source slug as this service accepts one: lowercase, digits, dashes. */
export const AUTHENTIK_SOURCE_SLUG = /^[a-z0-9][a-z0-9-]{0,49}$/;

/** The longest label a source may carry on a wallet's button. */
export const AUTHENTIK_SOURCE_LABEL_MAX = 40;

/**
 * The ID-token claim that says Authentik signed the person in through an emailed
 * sign-in LINK — the wallet's `wallet-source-email` flow — opened in the browser that
 * asked for it. Authentik's own `amr` cannot say so (it covers passwords, passkeys,
 * smart cards and MFA), so `deploy/authentik/wallet-sign-in.yaml` records the login as
 * `auth_method: email_link` and its email scope mapping turns that into this claim.
 *
 * That login proved the inbox the way this service's own emailed code does, so an
 * existing account it signs in to is not sent the code as well. Only the literal
 * `true` counts, read from a token this service verified.
 */
export const AUTHENTIK_INBOX_PROVEN_CLAIM = 'cosmos_inbox_proven';

/**
 * How long an emailed code lives.
 *
 * Fifteen minutes. The flow starts in the wallet and finishes in a mail client,
 * possibly on another device, and a code that expires while someone is still
 * finding the email produces a retry — which is a second email, and email is the
 * leg that reaches a stranger's inbox.
 */
export const LOGIN_CODE_TTL_MS = 15 * 60 * 1000;

/**
 * How many wrong codes burn a login code.
 *
 * Six digits is a million, so five attempts is not a meaningful bound on
 * guessing — it bounds how long one intercepted code stays useful, and it stops
 * an unbounded loop against a live row. A burned code is replaced by asking for
 * another, which is rate-limited in turn.
 */
export const LOGIN_CODE_MAX_ATTEMPTS = 5;

/**
 * One code per mailbox per minute.
 *
 * The cooldown is enforced on the row, not only by the route budget: the route
 * is keyed by consumer plus client address, and the thing being protected is
 * somebody else's inbox. Rotating an address must not buy another email.
 */
export const LOGIN_CODE_RESEND_MS = 60 * 1000;

/**
 * Emailed codes one mailbox may be sent in a day, by the email door.
 *
 * The cooldown above bounds the RATE; this bounds the TOTAL. A code is six digits
 * and each takes five guesses before it burns, so an attacker who can make this
 * service mail a victim once a minute gets ~7,200 blind guesses a day at that
 * inbox — about a 0.7% chance, every day, of finishing a sign-in as them. Ten a
 * day is 50 guesses: more than a person who fumbles a few emails ever needs, and
 * a one-in-twenty-thousand chance for the attacker.
 */
export const LOGIN_CODE_DAILY_CAP = 10;

/**
 * What a finished sign-in buys.
 *
 * Long enough to type a password and let PBKDF2 run on a slow phone, short
 * enough that a leaked token is stale before anyone finds it. It is the only
 * credential that can create an account or put a backup under one, and it is
 * never refreshed — a person who takes longer signs in again.
 */
export const SESSION_TTL_MS = 30 * 60 * 1000;

/**
 * How far a signed timestamp may sit from this server's clock.
 *
 * Ten minutes each way. A phone's clock is not NTP-disciplined, and a device
 * running a few minutes fast would otherwise have every signature it ever made
 * refused — with an error that blames the server.
 */
export const SIGNED_AT_SKEW_MS = 10 * 60 * 1000;

/**
 * How long a terminal handshake or login code row is kept before the sweeper
 * removes it.
 *
 * A row that is simply gone is indistinguishable from one that never existed,
 * and the two need different answers: "you already redeemed this" and "no such
 * handshake" are different sentences for the person staring at the screen.
 */
export const WALLET_AUTH_SWEEP_GRACE_MS = 24 * 60 * 60 * 1000;

// --- The backup box --------------------------------------------------------

/** Larger than any box the wallet writes by an order of magnitude; smaller than abuse. */
export const BACKUP_BOX_MAX_CHARS = 8192;

/**
 * The floor on the box's own PBKDF2 cost, and the ceiling on it.
 *
 * This service cannot open a box, but it does decide what it keeps, and a box is
 * only as strong as the derivation that sealed it: whoever reads this table gets
 * unlimited offline guesses at every row in it. A client that regressed to a
 * cheap cost would be uploading something close to plaintext with nothing on the
 * record to say so. The wallet seals well above the floor.
 *
 * The ceiling is not a security bound — it stops a caller storing a number that
 * makes its own box take an hour to open on the device that has to open it.
 */
export const BACKUP_MIN_ITERATIONS = 600_000;
export const BACKUP_MAX_ITERATIONS = 4_000_000;

/**
 * The floor and ceiling on a `v: 4` password door, which is Argon2id.
 *
 * Why Argon2id: whoever reads this table attacks every box offline, on GPUs, and
 * PBKDF2 (v2/v3) costs a GPU almost nothing but time. Argon2id also costs memory
 * per guess. The floor is OWASP's (19 MiB, 2 passes); the wallet seals at 64 MiB.
 * The ceilings stop a caller filing a box no device could open.
 */
export const BACKUP_ARGON2_MIN_MEMORY_KIB = 19_456;
export const BACKUP_ARGON2_MAX_MEMORY_KIB = 262_144;
export const BACKUP_ARGON2_MIN_PASSES = 2;
export const BACKUP_ARGON2_MAX_PASSES = 10;
export const BACKUP_ARGON2_MAX_PARALLELISM = 4;

/**
 * How many doors a v3 or v4 box may carry — a password, a few passkeys and (v4)
 * one recovery door.
 *
 * Each slot is another way to open the same backup, so this is a ceiling on how
 * many keys to one person's seed the wallet can file here, not a feature limit.
 * The wallet writes one password slot at most and one passkey per device family.
 */
export const BACKUP_MAX_SLOTS = 8;

/**
 * A slot holds the box's 32-byte data key, AES-GCM-sealed: 32 bytes of key and
 * a 16-byte tag. Anything else is not a key the wallet wrapped.
 */
export const BACKUP_WRAPPED_KEY_BYTES = 48;

/** WebAuthn caps a credential id at 1023 bytes; base64url makes that 1364 chars. */
export const BACKUP_PASSKEY_ID_MAX_CHARS = 1364;

// --- Rate limits -----------------------------------------------------------
//
// Budgets are per consumer + client address (per /64 on IPv6). The window is
// fixed, so the true ceiling across a boundary is twice these numbers.
//
// Note what the subject means on these routes. The wallet reaches them with the
// SHARED public key, so every anonymous wallet on the platform is one consumer
// and the client address is the only thing telling them apart. That makes the
// per-address budgets the real ones here, and it is why the email route carries
// a cooldown on the row as well.

const WALLET_AUTH_WINDOW_MS = 10 * 60 * 1000;

/**
 * `POST /v1/wallet/auth/oauth/authorize`.
 *
 * Every call writes a handshake row that outlives its TTL by the sweep grace, so
 * a loop grows the table a day at a time. A person who fumbles a consent screen
 * retries a handful of times; twenty leaves room for that.
 */
export const WALLET_AUTH_AUTHORIZE_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-auth-authorize',
  limit: 20,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

/**
 * `GET /v1/wallet/auth/oauth/session/:state`.
 *
 * Deliberately loose: a wallet polls this every couple of seconds for as long as
 * someone reads a consent screen, which is the normal, correct use of the route.
 * It exists to stop a loop, not to pace a client.
 */
export const WALLET_AUTH_POLL_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-auth-poll',
  limit: 600,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

/**
 * `POST /v1/wallet/auth/email/start` — the tight one.
 *
 * This is the only route here that makes the service send mail to an address the
 * caller chose. Five in ten minutes per address, on top of the per-row cooldown
 * that protects a single mailbox from an address rotation.
 */
export const WALLET_AUTH_EMAIL_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-auth-email',
  limit: 5,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

/**
 * `POST /v1/wallet/auth/email/verify` and `/oauth/claim`.
 *
 * A redemption is one call per finished sign-in. The budget is what stops a
 * caller walking the code space of somebody else's live login code faster than
 * `LOGIN_CODE_MAX_ATTEMPTS` can burn it — the attempt counter is the real bound,
 * this one keeps the attempt counter from being reached by a machine.
 */
export const WALLET_AUTH_CLAIM_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-auth-claim',
  limit: 30,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

/**
 * `POST /v1/wallet/auth/finish` and `PUT /v1/wallet/backup`.
 *
 * Both verify an ed25519 signature before they write, which costs real CPU on a
 * route reachable with the shared key. Both are also once-per-flow in any honest
 * use.
 */
export const WALLET_AUTH_FINISH_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-auth-finish',
  limit: 20,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

/**
 * `PUT /v1/wallet/addresses`.
 *
 * A budget of its own rather than `finish`'s: a wallet reports its addresses
 * right after a sign-in, and sharing one budget would let that report spend the
 * sign-in's. Each call verifies up to one signature per chain plus the
 * account's, so it stays as tight as `finish`.
 */
export const WALLET_ADDRESSES_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-addresses',
  limit: 20,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

// --- Sweeper ---------------------------------------------------------------

/**
 * How many stale rows one sweep pass retires, per table.
 *
 * A bound rather than a target: the sweeper runs every minute, so a backlog
 * drains over a few passes instead of arriving as one long transaction holding
 * an advisory lock while the rest of the service waits behind it.
 */
export const WALLET_AUTH_SWEEP_BATCH_SIZE = 500;

// --- Sponsored recovery setup ------------------------------------------------
//
// The weights are the WALLET's own (its `src/constants/recovery.ts`), repeated
// here because this service builds the sponsored variant of the envelope. The
// wallet matches it against its template before signing, so a drift here is a
// refusal on the device, never a weaker account.

/** The device key's weight, and every threshold on the account. */
export const RECOVERY_DEVICE_WEIGHT = 10;

/** Each recovery server's weight: half, so the two together are exactly enough. */
export const RECOVERY_SERVER_WEIGHT = 5;

/** Seconds a sponsored setup stays valid. Long enough to sign, short enough to expire. */
export const RECOVERY_SETUP_TIMEOUT_S = 300;

/**
 * `POST /v1/wallet/recovery/setup`, per client address. Every call it admits
 * costs the operator a reserve, so it is tight.
 */
export const WALLET_RECOVERY_SETUP_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-recovery-setup',
  limit: 5,
  windowMs: WALLET_AUTH_WINDOW_MS,
};

/**
 * The same route, per consumer: a ceiling no address rotation gets past. Every
 * anonymous wallet is the one public consumer, so this is the operator's global
 * budget for sponsorships.
 */
export const WALLET_RECOVERY_SETUP_GLOBAL_RATE_LIMIT: RateLimitPolicy = {
  name: 'wallet-recovery-setup-global',
  limit: 200,
  windowMs: WALLET_AUTH_WINDOW_MS,
  per: 'consumer',
};

/**
 * The header `finish` and `recovery/setup` read the session token from.
 *
 * Not `Authorization`: through APISIX that header carries the wallet's API key,
 * and the gateway route strips `Authorization` and `apikey` before proxying — so
 * a session token sent there never arrives, and the wallet sees a 401 for a token
 * it did send. `Authorization: Bearer` is still read as a fallback, for a direct
 * call with no gateway in front.
 */
export const WALLET_SESSION_HEADER = 'x-wallet-session';

/**
 * Wallets one account may keep a backup of. A person has a handful — one per
 * device they set up, a savings wallet, a testnet one. The cap exists because a
 * sign-in hands every box back in one response, on a route the shared key
 * reaches, and an unbounded list is an unbounded response.
 */
export const WALLET_MAX_BACKUPS = 20;

/**
 * Entries one `PUT /v1/wallet/addresses` may list. At most one per chain, so the
 * four chains a wallet derives today never reach it; the headroom lets a new
 * chain ship without a change here. The bound is what matters: every entry costs
 * a signature verification (an ed25519 check or a secp256k1 recovery) on a route
 * the shared key reaches, refused by validation before any of them runs.
 */
export const WALLET_ADDRESSES_MAX_ENTRIES = 8;

/**
 * The at-rest seal on stored backups (`backup-cipher.ts`): the prefix that marks a
 * sealed row (a row without it predates the seal), an AES-256 key, and GCM's IV.
 * The prefix carries the scheme's version so a later one can sit beside it.
 */
export const BACKUP_AT_REST_PREFIX = 'enc1';
export const BACKUP_AT_REST_KEY_BYTES = 32;
export const BACKUP_AT_REST_IV_BYTES = 12;

/**
 * Longest signature a sign-in or backup request may carry. The longest form
 * accepted is a secp256k1 XRP Ledger key with its DER signature
 * (`<66 hex>:<up to 144 hex>`, 211 characters); a Starknet key and signature is
 * 195, an EVM signature in 0x-hex 132, base64 Ed25519 88 (see
 * `wallet-message-signature`). Bounded so the verifier never decodes a megabyte
 * of junk on a route the shared key reaches.
 */
export const WALLET_SIGNATURE_MAX_CHARS = 256;

/**
 * How a wallet on each chain signs a challenge, for the API reference: the
 * format its own wallets produce, as `wallet-message-signature` checks it. One
 * sentence shared by every wallet route that names a chain.
 */
export const WALLET_CHAIN_SIGNING =
  'Stellar, Solana and Fogo sign the challenge with ed25519 over its UTF-8 bytes ' +
  '(base64 or base58); Monad, Arc and the other EVM networks with EIP-191 ' +
  '`personal_sign` (0x-hex); Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash and ' +
  'Zcash with a BIP-137 signed message (base64; legacy, P2SH-SegWit and native ' +
  'SegWit addresses); Tron with TIP-191 (`signMessageV2`, 0x-hex); Sui with a ' +
  'personal message (its serialized signature, base64); NEAR implicit accounts ' +
  'with ed25519 over the bytes (base64, base58 or hex). On the XRP Ledger, Aptos, ' +
  'Movement, Cardano, TON ' +
  '(wallet v4r2 or v5r1) and Starknet (the standard account of the key, deployed or not), whose ' +
  'address is a hash of the key, the signature is `<public key hex>:<signature hex>`. ' +
  'Chains past Stellar, Solana, Monad and Arc only in an isolated wallet app.';

/**
 * The header a wallet app's pages send its app id in (`X-Cosmos-App`), on every
 * sign-in route they call. Absent, a request is the Cosmos Pay Wallet's own. The
 * gateway route these pages reach must list it in its CORS `allow_headers`.
 */
export const WALLET_APP_HEADER = 'x-cosmos-app';
