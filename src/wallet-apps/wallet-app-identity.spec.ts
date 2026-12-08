import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  jwkThumbprint,
  newAppSigningKey,
  publicJwk,
  signIdentityToken,
  verifyIdentityToken,
  type IdentityClaims,
} from '@/wallet-apps/wallet-app-identity';
import { WALLET_APP_IDENTITY_TOKEN_TTL_S } from '@/wallet-apps/wallet-apps.constants';

const ISSUER = 'https://api.example.com';
const APP = 'app_0123456789abcdef01234567';
const NOW = Date.parse('2026-12-06T20:00:00Z');

const CLAIMS: IdentityClaims = {
  issuer: ISSUER,
  appId: APP,
  userId: 'appuser_1',
  email: 'ada@example.com',
  name: 'Ada',
  avatar: null,
  method: 'google',
  wallets: [{ chain: 'stellar', address: 'GABC' }],
};

const decode = (part: string) =>
  JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('wallet-app-identity', () => {
  const KEY = newAppSigningKey();

  it('signs a JWT any JOSE library verifies from the app’s published key', () => {
    const { token, expiresInSeconds } = signIdentityToken(CLAIMS, KEY, NOW);
    expect(expiresInSeconds).toBe(WALLET_APP_IDENTITY_TOKEN_TTL_S);

    const [h, p, sig] = token.split('.');
    expect(decode(h)).toEqual({ alg: 'EdDSA', typ: 'JWT', kid: KEY.kid });

    // What a developer's backend does: the JWK alone, nothing private.
    const key = createPublicKey({ key: publicJwk(KEY), format: 'jwk' });
    expect(
      verify(
        null,
        Buffer.from(`${h}.${p}`),
        key,
        Buffer.from(sig, 'base64url'),
      ),
    ).toBe(true);
  });

  it('carries the OpenID claim names, the app as audience and the user as subject', () => {
    const { token } = signIdentityToken(CLAIMS, KEY, NOW);
    expect(decode(token.split('.')[1])).toEqual({
      iss: ISSUER,
      aud: APP,
      sub: 'appuser_1',
      iat: NOW / 1000,
      exp: NOW / 1000 + WALLET_APP_IDENTITY_TOKEN_TTL_S,
      email: 'ada@example.com',
      email_verified: true,
      name: 'Ada',
      picture: null,
      auth_method: 'google',
      wallets: [{ chain: 'stellar', address: 'GABC' }],
    });
  });

  it('publishes an Ed25519 key, never anything private', () => {
    const jwk = publicJwk(KEY);
    expect(jwk).toMatchObject({
      kty: 'OKP',
      crv: 'Ed25519',
      alg: 'EdDSA',
      use: 'sig',
    });
    expect(Object.keys(jwk).sort()).toEqual(
      ['alg', 'crv', 'kid', 'kty', 'use', 'x'].sort(),
    );
    expect(JSON.stringify(jwk)).not.toContain(KEY.seed);
  });

  it('makes a new random key every time: nothing derived, nothing shared', () => {
    const other = newAppSigningKey();
    expect(other.kid).not.toBe(KEY.kid);
    expect(other.seed).not.toBe(KEY.seed);
    expect(Buffer.from(KEY.seed, 'base64url')).toHaveLength(32);
  });

  it('names each key by its RFC 7638 thumbprint', () => {
    // The members in lexicographic order, no spaces (RFC 7638 §3.2).
    const canonical = `{"crv":"Ed25519","kty":"OKP","x":"${KEY.publicKey}"}`;
    expect(KEY.kid).toBe(
      createHash('sha256').update(canonical).digest('base64url'),
    );
    expect(jwkThumbprint(KEY.publicKey)).toBe(KEY.kid);
  });

  describe('verifyIdentityToken', () => {
    const expected = { jwks: [publicJwk(KEY)], issuer: ISSUER, appId: APP };

    it('accepts its own token for its own app', () => {
      const { token } = signIdentityToken(CLAIMS, KEY, NOW);
      expect(verifyIdentityToken(token, expected, NOW + 1000)?.sub).toBe(
        'appuser_1',
      );
    });

    it('verifies against whichever key the token names, so a rotation signs nobody out', () => {
      const next = newAppSigningKey();
      const { token } = signIdentityToken(CLAIMS, KEY, NOW);
      expect(
        verifyIdentityToken(
          token,
          { ...expected, jwks: [publicJwk(next), publicJwk(KEY)] },
          NOW,
        ),
      ).not.toBeNull();
    });

    it('refuses a token for another app', () => {
      const { token } = signIdentityToken(CLAIMS, KEY, NOW);
      expect(
        verifyIdentityToken(
          token,
          { ...expected, appId: 'app_ffffffffffffffffffffffff' },
          NOW,
        ),
      ).toBeNull();
    });

    it('refuses a token signed with another app’s key', () => {
      const { token } = signIdentityToken(CLAIMS, newAppSigningKey(), NOW);
      expect(verifyIdentityToken(token, expected, NOW)).toBeNull();
    });

    it('refuses a token whose key was dropped from the set', () => {
      const { token } = signIdentityToken(CLAIMS, KEY, NOW);
      expect(
        verifyIdentityToken(
          token,
          { ...expected, jwks: [publicJwk(newAppSigningKey())] },
          NOW,
        ),
      ).toBeNull();
    });

    it('refuses a token past its expiry', () => {
      const { token } = signIdentityToken(CLAIMS, KEY, NOW);
      expect(
        verifyIdentityToken(
          token,
          expected,
          NOW + WALLET_APP_IDENTITY_TOKEN_TTL_S * 1000,
        ),
      ).toBeNull();
    });

    it('refuses an edited payload', () => {
      const { token } = signIdentityToken(CLAIMS, KEY, NOW);
      const [h, p, s] = token.split('.');
      const edited = Buffer.from(
        JSON.stringify({ ...decode(p), email: 'mallory@example.com' }),
      ).toString('base64url');
      expect(
        verifyIdentityToken(`${h}.${edited}.${s}`, expected, NOW),
      ).toBeNull();
    });

    it('refuses a key id pointed at another key', () => {
      const other = newAppSigningKey();
      const { token } = signIdentityToken(
        CLAIMS,
        { ...other, kid: KEY.kid },
        NOW,
      );
      expect(verifyIdentityToken(token, expected, NOW)).toBeNull();
    });

    it('refuses junk without throwing', () => {
      expect(verifyIdentityToken('not.a.jwt', expected, NOW)).toBeNull();
      expect(verifyIdentityToken('', expected, NOW)).toBeNull();
    });
  });
});
