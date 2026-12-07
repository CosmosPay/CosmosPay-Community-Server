import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { WALLET_APP_IDENTITY_TOKEN_TTL_S } from '@/wallet-apps/wallet-apps.constants';

/**
 * The identity token an app's backend accepts: a JWT signed with Ed25519
 * (`alg: EdDSA`), verified against the app's own key set at
 * `/v1/wallet-apps/jwks/{appId}` with any standard JOSE library and no call to
 * this service.
 *
 * Every app has keys of its own (product owner, 2026-12-06: "keys separated per
 * app, as in Authentik"): random Ed25519 keys made for that app, never derived
 * from a deployment secret and never shared with another app. A key that leaks
 * signs for one app only, and rotating it touches no other app. The seed is kept
 * sealed at rest (`wallet-apps.service.ts`); this file only makes, signs and
 * verifies.
 *
 * Pure: `node:crypto` only, no config, no Prisma.
 */

/** A wallet the user holds in the app, as the token lists it. */
export interface IdentityWallet {
  chain: string;
  address: string;
}

/** What one token says about one user of one app. */
export interface IdentityClaims {
  /** The deployment's public base URL (`WALLET_AUTH_PUBLIC_BASE_URL`). */
  issuer: string;
  /** The app the token is for. A backend checks `aud` equals its own app id. */
  appId: string;
  /** The user's id IN THIS APP (a `wallet_app_user` row), never an account id. */
  userId: string;
  email: string;
  name: string | null;
  avatar: string | null;
  /** How the email was proven the last time: `google`, `github`, `email`… */
  method: string;
  wallets: IdentityWallet[];
}

/** One app key as this file needs it: its id, public half and 32-byte seed. */
export interface AppSigningKey {
  kid: string;
  /** The public key, base64url (the JWK's `x`). */
  publicKey: string;
  /** The private key's seed, base64url (the JWK's `d`). */
  seed: string;
}

/** A public key as the key set publishes it. */
export interface IdentityJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  alg: 'EdDSA';
  use: 'sig';
}

/**
 * The key id of a public key: its RFC 7638 thumbprint (SHA-256 over the
 * required members in lexicographic order). It changes exactly when the key
 * does, says nothing else, and anyone holding the JWK can recompute it.
 */
export function jwkThumbprint(x: string): string {
  const canonical = JSON.stringify({ crv: 'Ed25519', kty: 'OKP', x });
  return createHash('sha256').update(canonical).digest('base64url');
}

/** A new random key for one app. */
export function newAppSigningKey(): AppSigningKey {
  const { privateKey } = generateKeyPairSync('ed25519');
  const jwk = privateKey.export({ format: 'jwk' });
  const x = jwk.x as string;
  return { kid: jwkThumbprint(x), publicKey: x, seed: jwk.d as string };
}

/** The JWK a backend verifies with. */
export function publicJwk(key: {
  kid: string;
  publicKey: string;
}): IdentityJwk {
  return {
    kty: 'OKP',
    crv: 'Ed25519',
    x: key.publicKey,
    kid: key.kid,
    alg: 'EdDSA',
    use: 'sig',
  };
}

const b64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Sign an identity token with one of the app's keys.
 *
 * Claim names are the OpenID Connect ones where one exists (`sub`, `email`,
 * `email_verified`, `name`, `picture`), so a backend that already reads ID tokens
 * reads this one. `email_verified` is always true: a token is only ever issued after
 * `finish`, which needs an email proven by a provider or by the inbox itself.
 */
export function signIdentityToken(
  claims: IdentityClaims,
  key: AppSigningKey,
  now = Date.now(),
): { token: string; expiresInSeconds: number } {
  const privateKey = createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey, d: key.seed },
    format: 'jwk',
  });
  const iat = Math.floor(now / 1000);
  const header = { alg: 'EdDSA', typ: 'JWT', kid: key.kid };
  const payload = {
    iss: claims.issuer,
    aud: claims.appId,
    sub: claims.userId,
    iat,
    exp: iat + WALLET_APP_IDENTITY_TOKEN_TTL_S,
    email: claims.email,
    email_verified: true,
    name: claims.name,
    picture: claims.avatar,
    auth_method: claims.method,
    wallets: claims.wallets,
  };
  const signingInput = `${b64url(header)}.${b64url(payload)}`;
  const signature = sign(null, Buffer.from(signingInput), privateKey);
  return {
    token: `${signingInput}.${signature.toString('base64url')}`,
    expiresInSeconds: WALLET_APP_IDENTITY_TOKEN_TTL_S,
  };
}

/**
 * The payload of a token signed for `appId` by one of the keys in `jwks`, or null
 * when the key, the signature, the audience, the issuer or the expiry is wrong.
 * What a backend does with a JOSE library, here for the specs and for any route
 * that needs it. Never throws on input.
 */
export function verifyIdentityToken(
  token: string,
  expected: { jwks: IdentityJwk[]; issuer: string; appId: string },
  now = Date.now(),
): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(
      Buffer.from(parts[0], 'base64url').toString('utf8'),
    ) as { alg?: unknown; kid?: unknown };
    const jwk = expected.jwks.find((k) => k.kid === header.kid);
    if (header.alg !== 'EdDSA' || !jwk) return null;
    const ok = verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url'),
    );
    if (!ok) return null;
    const payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    if (payload.iss !== expected.issuer || payload.aud !== expected.appId) {
      return null;
    }
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
