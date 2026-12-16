import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { CHAINS, isChain } from '@/chains/chains.constants';
import {
  normalizeWalletAddress,
  type WalletChain,
  walletChainName,
} from '@/chains/wallet-chains';
import { WalletAuthMethod, WalletAuthProvider } from '@generated/prisma/client';
import { openJson, sealJson } from '@/common/sealed-box';
import {
  AUTHENTIK_INBOX_PROVEN_CLAIM,
  AUTHENTIK_SOURCE_FLOW_PREFIX,
  BACKUP_ARGON2_MAX_MEMORY_KIB,
  BACKUP_ARGON2_MAX_PARALLELISM,
  BACKUP_ARGON2_MAX_PASSES,
  BACKUP_ARGON2_MIN_MEMORY_KIB,
  BACKUP_ARGON2_MIN_PASSES,
  BACKUP_BOX_MAX_CHARS,
  BACKUP_MAX_ITERATIONS,
  BACKUP_MAX_SLOTS,
  BACKUP_MIN_ITERATIONS,
  BACKUP_PASSKEY_ID_MAX_CHARS,
  BACKUP_WRAPPED_KEY_BYTES,
  OIDC_MAX_AGE_S,
  SESSION_TTL_MS,
  SIGNED_AT_SKEW_MS,
} from '@/wallet-auth/wallet-auth.constants';

/**
 * The rules of the wallet's own sign-in, with nothing but `node:*` and the SDK.
 *
 * Everything here DECIDES something: whether a PKCE verifier matches, which email
 * a provider actually verified, whether a session token is still good, whether a
 * backup box is one the wallet could have produced, what exactly a signature has
 * to cover. None of it touches Prisma, the network or the config, so the spec
 * beside it reaches all of it — the service only wires these to storage.
 *
 * Ported from the developer platform's `src/lib/wallet-auth-core.ts`. Two things
 * in here are a CONTRACT with the wallet and must not drift: the two challenge
 * strings, which the wallet builds byte for byte in its own `src/lib/signIn.ts`,
 * and the shape of a backup box.
 */

/* ------------------------------- providers -------------------------------- */

/** The wire spelling of a provider, which is what the wallet sends. */
export const PROVIDER_WIRE = {
  [WalletAuthProvider.GOOGLE]: 'google',
  [WalletAuthProvider.GITHUB]: 'github',
  [WalletAuthProvider.AUTHENTIK]: 'authentik',
} as const satisfies Record<WalletAuthProvider, string>;

export type ProviderWire = (typeof PROVIDER_WIRE)[WalletAuthProvider];

/**
 * A Map, not an object literal.
 *
 * The value comes off the wire, and an object literal answers `__proto__`,
 * `constructor` and `toString` from its prototype chain — so `providerFromWire`
 * returned a truthy non-provider for input a caller chose. A Map has no
 * prototype keys to inherit.
 */
const WIRE_TO_PROVIDER = new Map<string, WalletAuthProvider>([
  ['google', WalletAuthProvider.GOOGLE],
  ['github', WalletAuthProvider.GITHUB],
  ['authentik', WalletAuthProvider.AUTHENTIK],
]);

/** The provider a wire value names, or null. Never throws on caller input. */
export function providerFromWire(value: string): WalletAuthProvider | null {
  if (typeof value !== 'string') return null;
  return WIRE_TO_PROVIDER.get(value.toLowerCase()) ?? null;
}

/** The method a finished provider sign-in records. */
export function methodOfProvider(
  provider: WalletAuthProvider,
): WalletAuthMethod {
  switch (provider) {
    case WalletAuthProvider.GOOGLE:
      return WalletAuthMethod.GOOGLE;
    case WalletAuthProvider.GITHUB:
      return WalletAuthMethod.GITHUB;
    case WalletAuthProvider.AUTHENTIK:
      return WalletAuthMethod.AUTHENTIK;
  }
}

/** Is this the operator's OpenID Connect provider, whose endpoints come from discovery? */
export function isOidcProvider(provider: WalletAuthProvider): boolean {
  return provider === WalletAuthProvider.AUTHENTIK;
}

export interface ProviderEndpoints {
  authorize: string;
  token: string;
  scope: string;
  /** Where the access token is spent to read who the person is. */
  profile: string;
  /**
   * GitHub only: the verified-email list lives on its own endpoint, because the
   * profile's `email` field is whatever the person typed as public and carries
   * no verification at all.
   */
  emails?: string;
}

/**
 * The two providers whose endpoints are fixed. Authentik's are not — they are
 * whatever its discovery document says — so it is absent here by design and
 * `authorizationUrl` takes them as an argument for it.
 */
export const PROVIDER_ENDPOINTS: Record<
  Exclude<WalletAuthProvider, 'AUTHENTIK'>,
  ProviderEndpoints
> = {
  [WalletAuthProvider.GOOGLE]: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    profile: 'https://openidconnect.googleapis.com/v1/userinfo',
  },
  [WalletAuthProvider.GITHUB]: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    // `user:email` is what exposes the VERIFIED flag; the public profile email
    // carries none.
    scope: 'read:user user:email',
    profile: 'https://api.github.com/user',
    emails: 'https://api.github.com/user/emails',
  },
};

/**
 * Where a provider sends the person back.
 *
 * Registered with each provider exactly as this builds it, so `baseUrl` is the
 * public origin this service answers on — the gateway's, not the upstream's. A
 * redirect URI the provider does not hold verbatim is refused by the provider,
 * before anything here runs.
 *
 * Note the path differs from the developer platform's `/api/wallet/auth/...`.
 * Both have to be registered with Google and GitHub while both are serving.
 */
export function callbackUrl(
  baseUrl: string,
  provider: WalletAuthProvider,
): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}/v1/wallet/auth/oauth/callback/${PROVIDER_WIRE[provider]}`;
}

/**
 * The operator's Authentik page where a person manages their second factors,
 * derived from its issuer: an Authentik issuer is `{origin}/application/o/{slug}/`,
 * and its user interface is served from the same origin. Null for an issuer that
 * is not a URL — nothing is offered rather than a link that cannot load.
 */
export function mfaSettingsUrl(issuer: string, path: string): string | null {
  try {
    const { origin } = new URL(issuer);
    if (origin === 'null') return null;
    return `${origin}${path}`;
  } catch {
    return null;
  }
}

/**
 * Start an Authentik sign-in at one source (Google, GitHub…): that source's own flow,
 * opened with the wallet's authorization request as `next`. Authentik sends the flow
 * straight to the source; once the source has signed the person in (or enrolled them),
 * Authentik returns to `next` — it keeps the flow's query in the session — and the
 * authorization request completes as if the person had picked the source on Authentik's
 * own login page. `next` is the request's path and query: Authentik refuses an off-site
 * `next`, and the request lives on the issuer's origin. Null when it does not.
 */
export function sourceFlowUrl(
  issuer: string,
  source: string,
  authorization: string,
): string | null {
  try {
    const { origin } = new URL(issuer);
    const target = new URL(authorization);
    if (origin === 'null' || target.origin !== origin) return null;
    const next = encodeURIComponent(`${target.pathname}${target.search}`);
    return `${origin}/if/flow/${AUTHENTIK_SOURCE_FLOW_PREFIX}${source}/?next=${next}`;
  } catch {
    return null;
  }
}

/** What an OpenID Connect authorization request carries beyond the basics. */
export interface OidcAuthorization {
  /** From the provider's discovery document. */
  authorizationEndpoint: string;
  /** base64url(SHA-256(providerVerifier)) — PKCE between THIS service and the provider. */
  codeChallenge: string;
  /** Echoed inside the ID token; binds the provider's answer to this handshake. */
  nonce: string;
}

/** The scopes an OIDC sign-in asks for: an identity, a verified email, a name. */
export const OIDC_SCOPE = 'openid email profile';

/** The URL the wallet opens in a browser. */
export function authorizationUrl(
  provider: WalletAuthProvider,
  input: {
    clientId: string;
    redirectUri: string;
    state: string;
    oidc?: OidcAuthorization;
  },
): string {
  if (provider === WalletAuthProvider.AUTHENTIK) {
    if (!input.oidc)
      throw new Error('an OIDC sign-in needs its discovery endpoints');
    const q = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      response_type: 'code',
      scope: OIDC_SCOPE,
      state: input.state,
      nonce: input.oidc.nonce,
      code_challenge: input.oidc.codeChallenge,
      code_challenge_method: 'S256',
      // A fresh login, not whichever session the browser happened to hold —
      // that is how a second wallet ends up under the wrong person. The ID
      // token's `auth_time` is checked against the same bound, so this does
      // not rest on the provider honouring it. See OIDC_MAX_AGE_S for why this
      // is not `prompt=login`.
      max_age: String(OIDC_MAX_AGE_S),
    });
    return `${input.oidc.authorizationEndpoint}?${q.toString()}`;
  }
  const ep = PROVIDER_ENDPOINTS[provider];
  const q = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: ep.scope,
    state: input.state,
  });
  // Google: always show the account picker. Signing in to a WALLET with whichever
  // Google account the browser happened to have open is how somebody creates a
  // second wallet under the wrong email without ever being asked which one.
  if (provider === WalletAuthProvider.GOOGLE) q.set('prompt', 'select_account');
  if (provider === WalletAuthProvider.GITHUB) q.set('allow_signup', 'true');
  return `${ep.authorize}?${q.toString()}`;
}

/**
 * Whether an Authentik ID token says its login proved the inbox: the
 * `AUTHENTIK_INBOX_PROVEN_CLAIM` claim, literally `true` — not `"true"`, not `1`.
 *
 * This reads the payload WITHOUT checking the signature, so it must only ever be given
 * a token this service already verified: the one the callback checked against
 * Authentik's keys, issuer, audience, nonce and `max_age`, and sealed into the
 * handshake row. Anything unreadable is `false`, which keeps the emailed code.
 */
export function authentikProvedInbox(verifiedIdToken: string | null): boolean {
  const payload = verifiedIdToken?.split('.')[1];
  if (!payload) return false;
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    );
    return (
      typeof claims === 'object' &&
      claims !== null &&
      (claims as Record<string, unknown>)[AUTHENTIK_INBOX_PROVEN_CLAIM] === true
    );
  } catch {
    return false;
  }
}

/**
 * Whether a claim presents the device binding the callback issued (its SHA-256 is on
 * the handshake). Constant-time, and `false` when either side is missing: no binding
 * issued, or none presented, keeps the emailed code.
 */
export function bindingMatches(
  presented: string | null | undefined,
  storedHash: string | null | undefined,
): boolean {
  if (!presented || !storedHash) return false;
  const got = Buffer.from(sha256Hex(presented), 'utf8');
  const want = Buffer.from(storedHash, 'utf8');
  return got.length === want.length && timingSafeEqual(got, want);
}

/* --------------------------------- tokens --------------------------------- */

export const sha256Hex = (s: string): string =>
  createHash('sha256').update(s).digest('hex');

/** An opaque, URL-safe random token. 32 bytes: nobody guesses it. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** A uniform six-digit code. `randomInt`, never `Math.random`. */
export function sixDigitCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** The form an email is stored and looked up in. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/* ---------------------------------- PKCE ---------------------------------- */

/** A PKCE verifier and its S256 challenge, for this service's own leg to a provider. */
export function newPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256')
      .update(verifier, 'ascii')
      .digest('base64url'),
  };
}

/**
 * RFC 7636 S256: does `verifier` hash to `challenge`?
 *
 * The verifier is the whole credential of the provider flow. The `state` travels
 * through a browser and anyone who sees it can poll; only the device that opened
 * the handshake holds the verifier. Compared in constant time for the usual
 * reason, even though the challenge is not secret — there is no cost to doing it
 * right, and a future caller may pass something that is.
 */
export function pkceMatches(verifier: string, challenge: string): boolean {
  const got = Buffer.from(
    createHash('sha256').update(verifier, 'ascii').digest('base64url'),
  );
  const want = Buffer.from(challenge);
  return got.length === want.length && timingSafeEqual(got, want);
}

/* ------------------------------- identities ------------------------------- */

/** Who a provider says this is — only ever with an email it has VERIFIED. */
export interface ProviderIdentity {
  email: string;
  name: string | null;
  avatar: string | null;
  subject: string;
}

export type IdentityFailure = 'email_unverified' | 'profile_invalid';

export type IdentityResult =
  | { ok: true; identity: ProviderIdentity }
  | { ok: false; error: IdentityFailure };

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

const httpsUrl = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  try {
    return new URL(s).protocol === 'https:' ? s : null;
  } catch {
    return null;
  }
};

/**
 * Google's OIDC userinfo, reduced to what may be trusted.
 *
 * `email_verified` has to be literally `true`. A Google Workspace domain can hand
 * out addresses nobody has confirmed, and an account is looked up BY EMAIL — so
 * an unverified one is a way to sign in as somebody else's existing account.
 */
export function googleIdentity(userinfo: unknown): IdentityResult {
  const u = (userinfo ?? {}) as Record<string, unknown>;
  const email = str(u.email)?.toLowerCase() ?? null;
  const subject = str(u.sub);
  if (!email || !subject) return { ok: false, error: 'profile_invalid' };
  if (u.email_verified !== true)
    return { ok: false, error: 'email_unverified' };
  return {
    ok: true,
    identity: {
      email,
      name: str(u.name),
      avatar: httpsUrl(u.picture),
      subject,
    },
  };
}

/**
 * GitHub's user plus its email list, reduced the same way.
 *
 * The profile's own `email` field is whatever the person typed as public and
 * carries no verification at all, so it is never used. The primary address wins
 * when it is verified; otherwise the first verified one; otherwise there is no
 * identity to sign in with.
 */
export function githubIdentity(user: unknown, emails: unknown): IdentityResult {
  const u = (user ?? {}) as Record<string, unknown>;
  const subject =
    typeof u.id === 'number' || typeof u.id === 'string' ? String(u.id) : null;
  if (!subject) return { ok: false, error: 'profile_invalid' };
  const list = Array.isArray(emails)
    ? (emails as Record<string, unknown>[])
    : [];
  const verified = list.filter((e) => e && e.verified === true && str(e.email));
  const chosen = verified.find((e) => e.primary === true) ?? verified[0];
  if (!chosen) return { ok: false, error: 'email_unverified' };
  return {
    ok: true,
    identity: {
      email: (str(chosen.email) as string).toLowerCase(),
      name: str(u.name) ?? str(u.login),
      avatar: httpsUrl(u.avatar_url),
      subject,
    },
  };
}

/** A display name when the provider gave none. */
export function fallbackName(email: string, name?: string | null): string {
  return name?.trim() || email.split('@')[0] || 'Cosmos user';
}

/* ----------------------------- session token ------------------------------ */

/** What a completed sign-in is: an email proven one way or another. */
export interface WalletAuthIdentity {
  email: string;
  name: string | null;
  avatar: string | null;
  method: WalletAuthMethod;
  /**
   * The wallet app the email was proven for, or null for the Cosmos Pay Wallet.
   * A session is good only in the realm it was minted for: `finish` refuses a
   * token from another, so proving an inbox to one app never opens an account in
   * another, nor in the Cosmos Pay Wallet.
   */
  app?: string | null;
}

interface SessionPayload extends WalletAuthIdentity {
  v: 1;
  exp: number;
}

/** Part of the sealing key's derivation, so no other sealed box opens as a session. */
const SESSION_PURPOSE = 'wallet-auth-session';

/**
 * The token a sign-in hands the wallet.
 *
 * Stateless and sealed: AES-GCM under a key only this service derives, so it
 * cannot be forged or edited, and nothing about it sits in a table. The cost of
 * that is that it cannot be revoked — which is why it is short-lived and why
 * exactly one route accepts it.
 */
export function issueSessionToken(
  identity: WalletAuthIdentity,
  secret: string,
  now = Date.now(),
): string {
  const payload: SessionPayload = {
    v: 1,
    ...identity,
    exp: now + SESSION_TTL_MS,
  };
  return sealJson(payload, secret, SESSION_PURPOSE);
}

/** The identity a token carries, or null when it is forged, edited, malformed or stale. */
export function readSessionToken(
  token: string,
  secret: string,
  now = Date.now(),
): WalletAuthIdentity | null {
  const p = openJson<SessionPayload>(token, secret, SESSION_PURPOSE);
  if (!p || p.v !== 1 || typeof p.exp !== 'number' || p.exp < now) return null;
  if (typeof p.email !== 'string' || !p.email) return null;
  return {
    email: p.email,
    name: p.name ?? null,
    avatar: p.avatar ?? null,
    method: p.method,
    // A token minted before apps existed carries none: the Cosmos Pay Wallet's.
    app: typeof p.app === 'string' && p.app ? p.app : null,
  };
}

/* ------------------------------- signatures ------------------------------- */

/**
 * The challenge a device signs to finish a sign-in: it binds the proven email to
 * the address whose key the device holds, at a moment.
 *
 * MUST match the wallet byte for byte (`finishMessage` in its `src/lib/signIn.ts`).
 * Both sides pin the same literal in a test — `wallet-auth-core.spec.ts` here,
 * `tests/unit/signIn.test.ts` in the wallet; change one and no sign-in can finish.
 *
 * A distinct first line from every other message this service verifies, so a
 * signature made for one flow is worth nothing in another.
 */
export function finishMessage(
  email: string,
  address: string,
  signedAt: string,
  chain: WalletChain = 'stellar',
  app: string | null = null,
): string {
  return (
    `Cosmos Pay Wallet sign-in\n` +
    appLine(app) +
    chainLine(chain) +
    `email: ${normalizeEmail(email)}\n` +
    `account: ${address}\n` +
    `at: ${signedAt}`
  );
}

/**
 * The `chain:` line of a challenge, on every chain but Stellar.
 *
 * Absent on Stellar so the Stellar challenges stay byte for byte what the
 * wallet already signs. Present elsewhere because an ed25519 key is both a
 * Stellar G… and a Solana base58 address: the line binds a signature to the
 * chain it was made for, whatever the key.
 */
function chainLine(chain: WalletChain): string {
  return chain === 'stellar' ? '' : `chain: ${chain}\n`;
}

/**
 * The `app:` line of a challenge signed inside a wallet app, right after the
 * first line and before `chain:`.
 *
 * Absent for the Cosmos Pay Wallet, so its challenges stay byte for byte what it
 * already signs. Present in an app because one key can hold an account in two
 * realms (a phrase imported into two apps): the line binds a signature to the app
 * it was made in, so a signature captured in one is worth nothing in another.
 */
function appLine(app: string | null): string {
  return app ? `app: ${app}\n` : '';
}

/**
 * The challenge for replacing a backup's box — what `changePassword` on the
 * device sends.
 *
 * It covers the box's HASH, so a signature over one box cannot be replayed to
 * store another. Same contract as above: the wallet builds this string itself.
 */
export function backupMessage(
  address: string,
  box: string,
  signedAt: string,
  chain: WalletChain = 'stellar',
  app: string | null = null,
): string {
  return (
    `Cosmos Pay Wallet backup\n` +
    appLine(app) +
    chainLine(chain) +
    `account: ${address}\n` +
    `box: ${sha256Hex(box)}\n` +
    `at: ${signedAt}`
  );
}

/** One of a wallet's addresses: the chain and the address on it. */
export interface ChainAddress {
  chain: WalletChain;
  address: string;
}

/**
 * Why a wallet on `chain` cannot be named in this request, or null. The four
 * `CHAINS` everywhere; every other wallet chain only inside an app (`app` is the
 * app id, null for the Cosmos Pay Wallet): the Cosmos Pay Wallet, and the shared
 * apps whose users sign in through it, hold keys on those four only, so a wallet
 * anywhere else in its realm is one no device of it could have made.
 */
export function walletChainRefusal(
  chain: WalletChain,
  app: string | null,
): string | null {
  if (app || isChain(chain)) return null;
  return (
    `The Cosmos Pay Wallet holds wallets on ${CHAINS.join(', ')} only. ` +
    `A wallet on ${walletChainName(chain)} signs in through an isolated wallet app (X-Cosmos-App).`
  );
}

/**
 * The list an addresses challenge covers, before it is hashed: each entry as
 * `{chain}:{address}`, the address in its chain's stored spelling (EIP-55 on
 * the EVM networks, `normalizeWalletAddress`), sorted as plain strings, one per line, no trailing newline.
 * Sorted so the order the wallet lists them in changes nothing.
 */
export function addressList(entries: readonly ChainAddress[]): string {
  return entries
    .map(
      ({ chain, address }) =>
        `${chain}:${normalizeWalletAddress(chain, address)}`,
    )
    .sort()
    .join('\n');
}

/**
 * The challenge for recording a wallet's addresses on every chain
 * (`PUT /v1/wallet/addresses`). The account signs it, and so does EVERY listed
 * address with its own key, the same bytes: that is what proves one holder
 * behind all of them.
 *
 * It covers the SHA-256 of {@link addressList}, so a set of signatures stores
 * exactly the list it was made for. Its own first line, so no other challenge's
 * signature can be spent on it. Same contract as the ones above: the wallet
 * builds it byte for byte, and both sides pin the literal in a test.
 */
export function addressesMessage(
  account: string,
  entries: readonly ChainAddress[],
  signedAt: string,
  chain: WalletChain = 'stellar',
  app: string | null = null,
): string {
  return (
    `Cosmos Pay Wallet addresses\n` +
    appLine(app) +
    chainLine(chain) +
    `account: ${account}\n` +
    `addresses: ${sha256Hex(addressList(entries))}\n` +
    `at: ${signedAt}`
  );
}

/**
 * Why a list of addresses cannot be stored, or null. At most one entry per
 * chain (one row per chain), and an entry on the account's own chain is the
 * account itself: the sign-in address IS the wallet's address there, so any
 * other address on that chain is a second wallet this request cannot speak for.
 * Both sides compared in their stored spelling.
 */
export function addressesRefusal(
  account: ChainAddress,
  entries: readonly ChainAddress[],
): string | null {
  const seen = new Set<WalletChain>();
  for (const entry of entries) {
    if (seen.has(entry.chain)) {
      return `List each chain once: ${entry.chain} appears more than once.`;
    }
    seen.add(entry.chain);
    if (
      entry.chain === account.chain &&
      normalizeWalletAddress(entry.chain, entry.address) !==
        normalizeWalletAddress(account.chain, account.address)
    ) {
      return `The ${entry.chain} entry must be the account itself.`;
    }
  }
  return null;
}

/**
 * The challenge a wallet app's device signs to renew the user's identity token
 * (`POST /v1/wallet/auth/token`), with no email: the key that `finish` attached
 * to the account is the credential.
 *
 * Its own first line, so neither a sign-in nor a backup signature can be spent
 * on it, and always an `app:` line: there is no session to renew outside an app.
 */
export function appSessionMessage(
  app: string,
  address: string,
  signedAt: string,
  chain: WalletChain = 'stellar',
): string {
  return (
    `Cosmos Pay Wallet session\n` +
    appLine(app) +
    chainLine(chain) +
    `account: ${address}\n` +
    `at: ${signedAt}`
  );
}

/**
 * The challenge for asking the operator to sponsor an account's recovery
 * signers (`POST /v1/wallet/recovery/setup`). Its own first line, so a signature
 * made for a sign-in cannot be spent on a sponsorship and the other way round.
 *
 * Same contract as the two above: the wallet builds it byte for byte in its
 * `src/lib/recovery.ts`, and both sides pin the literal in a test.
 */
export function recoverySetupMessage(
  stellarAddress: string,
  signers: readonly string[],
  signedAt: string,
): string {
  return (
    `Cosmos Pay Wallet recovery setup\n` +
    `account: ${stellarAddress}\n` +
    `signers: ${[...signers].join(',')}\n` +
    `at: ${signedAt}`
  );
}

/**
 * Does `signatureBase64` prove that `address` produced `message`?
 *
 * Over the message's raw UTF-8 bytes, NOT over a digest — deliberately, and
 * unlike `@/aliases/alias-signing`, which frames a digest because it verifies
 * bytes a caller chose. These two challenges are fixed formats that begin with a
 * line no Stellar transaction envelope can, which is what makes signing them
 * safe. The wallet's `signChallenge` signs the same bytes and says the same
 * thing in its own comment; do not "unify" the two schemes.
 *
 * Returns a boolean and never throws: every input arrives from the wire, and a
 * verifier that crashes on junk is a denial of service on the sign-in route.
 */
export function verifyWalletSignature(
  address: string,
  message: string,
  signatureBase64: string,
): boolean {
  try {
    const sig = Buffer.from(signatureBase64, 'base64');
    // A wrong-length buffer is what `Buffer.from(…, 'base64')` silently
    // produces from junk input, and the SDK throws on it rather than
    // returning false.
    if (sig.length !== 64) return false;
    return Keypair.fromPublicKey(address).verify(
      Buffer.from(message, 'utf8'),
      sig,
    );
  } catch {
    return false;
  }
}

/**
 * Is `value` a syntactically valid, correctly checksummed Stellar account id?
 *
 * The checksum matters, not just the shape: an address with a typo in it decodes
 * to 32 perfectly plausible bytes, and verifying against those fails as "bad
 * signature" — which sends whoever is debugging it somewhere else entirely.
 */
export function isStellarAddress(value: string): boolean {
  try {
    Keypair.fromPublicKey(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Is a signed ISO timestamp close enough to now to accept?
 *
 * The format is pinned as well as the window: a parser that accepts anything
 * `Date.parse` understands accepts strings carrying their own offset, and "the
 * same instant written differently" is not what a replay window should have to
 * reason about.
 */
export function signedAtFresh(signedAt: string, now = Date.now()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(signedAt))
    return false;
  const t = Date.parse(signedAt);
  return Number.isFinite(t) && Math.abs(now - t) <= SIGNED_AT_SKEW_MS;
}

/* --------------------------------- backup --------------------------------- */

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

type Json = Record<string, unknown>;

const b64Bytes = (v: unknown): number | null =>
  typeof v === 'string' && B64.test(v) ? Buffer.from(v, 'base64').length : null;

/** 16-byte salt at least, and a PBKDF2 cost inside the band this service keeps. */
function passwordCostOk(salt: unknown, iter: unknown): boolean {
  const saltBytes = b64Bytes(salt);
  return (
    saltBytes !== null &&
    saltBytes >= 16 &&
    Number.isInteger(iter) &&
    (iter as number) >= BACKUP_MIN_ITERATIONS &&
    (iter as number) <= BACKUP_MAX_ITERATIONS
  );
}

/** A v4 password door's Argon2id cost, within the floor and the ceiling. */
function argon2CostOk(
  salt: unknown,
  m: unknown,
  t: unknown,
  p: unknown,
): boolean {
  const saltBytes = b64Bytes(salt);
  const within = (v: unknown, min: number, max: number) =>
    Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  return (
    saltBytes !== null &&
    saltBytes >= 16 &&
    within(m, BACKUP_ARGON2_MIN_MEMORY_KIB, BACKUP_ARGON2_MAX_MEMORY_KIB) &&
    within(t, BACKUP_ARGON2_MIN_PASSES, BACKUP_ARGON2_MAX_PASSES) &&
    within(p, 1, BACKUP_ARGON2_MAX_PARALLELISM)
  );
}

/**
 * One door of a v3 or v4 box: the data key, sealed under a password, a passkey
 * or (v4) the recovery key.
 *
 * A password slot is held to the same cost floor a v2 box is — it is exactly as
 * exposed to whoever reads this table. A passkey slot has no cost to check: its
 * key is the authenticator's PRF output, 32 bytes nobody can guess offline, and
 * `id` only tells the wallet which credential to ask for. A recovery slot (v4
 * only) is sealed under a random 32-byte key split between the two recovery
 * servers — nothing to guess offline either, and nothing but the IV and the
 * sealed key to check.
 */
function isBackupSlot(slot: unknown, version: 3 | 4): boolean {
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)) return false;
  const s = slot as Json;
  if (b64Bytes(s.iv) !== 12) return false;
  if (b64Bytes(s.data) !== BACKUP_WRAPPED_KEY_BYTES) return false;
  // Each version has one kind of password door: PBKDF2 in v3, Argon2id in v4 —
  // so a v4 box cannot smuggle in a cheap PBKDF2 door under the new version.
  if (s.kind === 'password') {
    return version === 4
      ? s.kdf === 'argon2id' && argon2CostOk(s.salt, s.m, s.t, s.p)
      : passwordCostOk(s.salt, s.iter);
  }
  if (s.kind === 'recovery') {
    return version === 4 && Object.keys(s).length === 3;
  }
  if (s.kind === 'passkey') {
    return (
      typeof s.id === 'string' &&
      s.id.length > 0 &&
      s.id.length <= BACKUP_PASSKEY_ID_MAX_CHARS &&
      B64URL.test(s.id)
    );
  }
  return false;
}

/**
 * At most one recovery door, and never ONLY that one. The recovery door is how
 * a forgotten password is replaced, not the lock itself: a box whose sole door
 * is the two servers' key would be a backup those two servers, together, hold
 * outright — and a person who never set a password or a passkey.
 */
function recoveryDoorsOk(slots: Json[]): boolean {
  const recovery = slots.filter((s) => s.kind === 'recovery').length;
  return recovery <= 1 && recovery < slots.length;
}

/**
 * Is this a box the wallet could have produced?
 *
 * Three shapes, all the wallet's sealed-box JSON:
 *
 *  - `v: 2` — the seed sealed straight under a password: a salt, an IV, the
 *    ciphertext and the PBKDF2 cost.
 *  - `v: 3` — the seed sealed under a random data key, and that key sealed once
 *    per door in `slots`: a password (PBKDF2), a passkey, or both. It is what
 *    lets a person restore with a fingerprint and no password at all.
 *  - `v: 4` — the same slots, but its password door is Argon2id (never PBKDF2),
 *    and it may add one recovery door, never as the only one.
 *
 * Nothing that would let any of them sit here as something weaker: every password
 * door meets its KDF's cost floor, whichever version carries it. Structure only —
 * whether it OPENS is a question for a secret this service never sees.
 */
export function isBackupBox(box: string): boolean {
  if (typeof box !== 'string' || !box || box.length > BACKUP_BOX_MAX_CHARS)
    return false;
  let b: Json;
  try {
    b = JSON.parse(box) as Json;
  } catch {
    return false;
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
  // 12-byte IV and a ciphertext, as the wallet writes them, in both versions.
  if (b64Bytes(b.iv) !== 12 || b64Bytes(b.data) === null) return false;
  if (b.v === 2) return passwordCostOk(b.salt, b.iter);
  if (b.v === 3 || b.v === 4) {
    const version = b.v;
    const slots = b.slots;
    return (
      Array.isArray(slots) &&
      slots.length > 0 &&
      slots.length <= BACKUP_MAX_SLOTS &&
      slots.every((slot) => isBackupSlot(slot, version)) &&
      recoveryDoorsOk(slots as Json[])
    );
  }
  return false;
}
