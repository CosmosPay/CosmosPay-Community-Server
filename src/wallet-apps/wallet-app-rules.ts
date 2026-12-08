import { randomBytes } from 'node:crypto';
import { CHAINS, type Chain } from '@/chains/chains.constants';
import { returnUrlProblem } from '@/common/return-url';
import {
  COSMOS_REALM,
  WALLET_APP_ID_BYTES,
  WALLET_APP_ID_PREFIX,
  WALLET_APP_ID_RE,
  WALLET_APP_LOOPBACK_HOSTS,
  WALLET_APP_METHODS,
  WALLET_APP_OAUTH_METHODS,
  WALLET_APP_ORIGIN_MAX_CHARS,
  type WalletAppMethod,
  type WalletAppOAuthMethod,
} from '@/wallet-apps/wallet-apps.constants';

/**
 * The rules of wallet apps, with nothing but `node:*`: what an origin is, what an
 * app id looks like, which sign-in methods an app may offer. None of it touches
 * Prisma or the config, so the spec beside it reaches all of it.
 */

/** A new app id: the prefix and random hex. */
export function newWalletAppId(): string {
  return `${WALLET_APP_ID_PREFIX}${randomBytes(WALLET_APP_ID_BYTES).toString('hex')}`;
}

/** Is this the shape of an app id? Checked before any lookup, so junk never reaches the table. */
export function isWalletAppId(value: unknown): value is string {
  return typeof value === 'string' && WALLET_APP_ID_RE.test(value);
}

/** The realm an app's rows live in, or the Cosmos Pay Wallet's own. */
export function realmOf(app: { id: string } | null): string {
  return app ? app.id : COSMOS_REALM;
}

/** The app id a realm names, or null for the Cosmos Pay Wallet's own. */
export function appIdOfRealm(realm: string): string | null {
  return realm === COSMOS_REALM ? null : realm;
}

/**
 * Why a value cannot be an app's origin, or null when it can.
 *
 * An origin is exactly what a browser sends in `Origin`: a scheme, a host and an
 * optional port, nothing else. It is compared byte for byte with that header, so a
 * trailing slash or a path here would be an origin no browser ever sends, and the
 * app would be refused for a reason nobody can see.
 */
export function originProblem(value: string): string | null {
  if (value.length > WALLET_APP_ORIGIN_MAX_CHARS) return 'is too long';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not an absolute URL';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return 'is not http or https';
  }
  if (
    url.protocol === 'http:' &&
    !WALLET_APP_LOOPBACK_HOSTS.has(url.hostname)
  ) {
    return 'is plain http off localhost (use https)';
  }
  if (url.origin !== value) {
    return `is not an origin (write it as ${url.origin})`;
  }
  return null;
}

/**
 * Does a request's `Origin` header name one of the app's origins?
 *
 * Exact comparison, on purpose: no wildcard, no suffix match. `Origin` is set by the
 * browser and cannot be changed by the page's script, so it is what stops another
 * site from signing people in under this app's name. A caller outside a browser can
 * send any `Origin` it likes, and that buys it nothing a direct call to the routes
 * would not: every proof here is still a handshake, a code or a signature.
 */
export function originAllowed(
  origin: string | undefined,
  allowed: readonly string[],
): boolean {
  if (!origin || origin === 'null') return false;
  return allowed.includes(origin);
}

/** Problems in a list of origins, one sentence each, or an empty list. */
export function originListProblems(origins: readonly string[]): string[] {
  return origins.flatMap((o) => {
    const problem = originProblem(o);
    return problem ? [`allowedOrigins entry "${o}" ${problem}`] : [];
  });
}

/**
 * Problems in a list of return URLs, one sentence each, or an empty list. The same
 * rules as the deployment's own `WALLET_AUTH_RETURN_URLS` (`returnUrlProblem`):
 * the callback sends the browser there with the handshake's `state`.
 */
export function returnUrlListProblems(urls: readonly string[]): string[] {
  return urls.flatMap((u) => {
    const problem = returnUrlProblem(u);
    return problem ? [`returnUrls entry "${u}" ${problem}`] : [];
  });
}

/** The methods a stored list names, in canonical order, unknown values dropped. */
export function knownMethods(values: readonly string[]): WalletAppMethod[] {
  return WALLET_APP_METHODS.filter((m) => values.includes(m));
}

/**
 * The chains of a list this service signs wallets in on, in the service's own
 * order (`CHAINS`), each once. What an app stores and answers as its `chains`.
 */
export function knownChains(values: readonly string[]): Chain[] {
  return CHAINS.filter((c) => values.includes(c));
}

/** Distinct values, first occurrence wins, so a stored list never repeats itself. */
export function distinct(values: readonly string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

/** A method an app may bring its own OAuth client for (Google, GitHub). */
export function isOauthMethod(method: string): method is WalletAppOAuthMethod {
  return (WALLET_APP_OAUTH_METHODS as readonly string[]).includes(method);
}

/**
 * The associated data an app key's seed is sealed with, after
 * `WALLET_APP_KEY_SEAL_CONTEXT`: its app and its kid, so a seed copied to another
 * row or another app does not open. The service and `backups:reencrypt` both
 * read it here: a second copy that drifted would leave every key unopenable.
 */
export function appKeySealAddress(appId: string, kid: string): string {
  return `${appId}:${kid}`;
}
