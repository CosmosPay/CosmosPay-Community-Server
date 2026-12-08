import {
  createHmac,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { Jwk } from '@/common/oidc/oidc-core';
import { OidcService } from '@/common/oidc/oidc.service';
import type { AppConfig } from '@/config/configuration';
import type { ExplorerActivity } from '@/explorer/explorer-account';
import { ExplorerAccountService } from '@/explorer/explorer-account.service';
import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';
import { ExplorerTokenService } from '@/explorer/explorer-token.service';
import { EXPLORER_ACTIVITY_LIMIT } from '@/explorer/explorer.constants';
import type { PrismaService } from '@/prisma/prisma.service';

/*
 * The explorer's route takes no API key: this token is the caller's whole
 * authority. Real RSA keys and real signatures, through the real OidcService
 * (its discovery and key-set cache), with only `fetch` answered here: a
 * verifier tested against a stub proves only that it calls the stub.
 */

const ISSUER = 'https://auth.example.com/application/o/explorer/';
const CLIENT_ID = 'explorer-client';
const DISCOVERY = `${ISSUER}.well-known/openid-configuration`;
const JWKS_URI = `${ISSUER}jwks/`;
const BEARER = (token: string) => `Bearer ${token}`;

const b64 = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString('base64url');

function rsaKey(kid: string) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = {
    ...(pair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid,
    use: 'sig',
    alg: 'RS256',
  } as Jwk;
  return { privateKey: pair.privateKey, jwk };
}

function jwt(
  alg: string,
  kid: string,
  claims: Record<string, unknown>,
  key: KeyObject,
): string {
  const input = Buffer.from(`${b64({ alg, typ: 'JWT', kid })}.${b64(claims)}`);
  const sig =
    alg === 'ES256'
      ? sign('sha256', input, { key, dsaEncoding: 'ieee-p1363' })
      : sign('sha256', input, key);
  return `${input.toString()}.${sig.toString('base64url')}`;
}

const now = () => Math.floor(Date.now() / 1000);

const claims = (over: Record<string, unknown> = {}) => ({
  iss: ISSUER,
  aud: CLIENT_ID,
  sub: '8d1f6f0e-3b5c-4f6a-9e2d-1c7b8a9f0e11',
  email: ' Ada@Example.com ',
  email_verified: true,
  iat: now() - 10,
  exp: now() + 300,
  ...over,
});

const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );

const ACCOUNT = {
  id: 'acc_1',
  chain: 'stellar',
  address: 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO',
  backups: [
    {
      chain: 'stellar',
      address: 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO',
    },
    { chain: 'monad', address: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01' },
    { chain: 'arc', address: '0xabcdef0123456789abcdef0123456789abcdef01' },
    {
      chain: 'solana',
      address: '7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs',
    },
  ],
};

const event = (id: string, createdAt: string): ExplorerActivity => ({
  id,
  product: 'swaps',
  kind: 'swap',
  network: 'stellar',
  txHash: null,
  amount: '1',
  asset: 'XLM',
  status: 'succeeded',
  createdAt,
});

const realFetch = global.fetch;

describe('ExplorerAccountService', () => {
  const key = rsaKey('k1');

  afterEach(() => {
    global.fetch = realFetch;
  });

  function setup(
    opts: {
      issuer?: string;
      clientId?: string;
      keys?: Jwk[];
      providerDown?: boolean;
    } = {},
  ) {
    const state = { keys: opts.keys ?? [key.jwk] };
    const fetchMock = jest.fn((url: string) => {
      if (opts.providerDown) return Promise.reject(new Error('ECONNREFUSED'));
      if (url === DISCOVERY) {
        return json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}authorize/`,
          token_endpoint: `${ISSUER}token/`,
          jwks_uri: JWKS_URI,
        });
      }
      if (url === JWKS_URI) return json({ keys: state.keys });
      return Promise.resolve(new Response('', { status: 404 }));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const prisma = {
      walletAccount: { findUnique: jest.fn().mockResolvedValue(ACCOUNT) },
      consumer: { findUnique: jest.fn().mockResolvedValue({ id: 'cons_1' }) },
    };
    const config = {
      get: jest.fn().mockReturnValue({
        oidcIssuer: opts.issuer ?? ISSUER,
        oidcClientId: opts.clientId ?? CLIENT_ID,
      }),
    } as unknown as ConfigService<AppConfig, true>;
    const registry = new ExplorerActivitySources();
    const source = {
      key: 'test',
      recent: jest
        .fn()
        .mockResolvedValue([event('e1', '2026-12-01T10:00:00.000Z')]),
    };
    registry.register(source);
    const service = new ExplorerAccountService(
      new ExplorerTokenService(new OidcService(), config),
      prisma as unknown as PrismaService,
      registry,
    );
    return { service, prisma, source, state, fetchMock, registry };
  }

  async function refusal(promise: Promise<unknown>) {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    const api = error as ApiError;
    return { status: api.getStatus(), code: api.code, message: api.message };
  }

  describe('a good token with a verified email', () => {
    it('answers the account’s wallets, deduplicated, and its activity', async () => {
      const { service, prisma, source } = setup();
      const token = jwt('RS256', 'k1', claims(), key.privateKey);

      const result = await service.read(BEARER(token));

      // Found by the proven email, normalized, in the Cosmos Pay Wallet's own realm
      // (never a wallet app's users); nothing but chain and address.
      expect(prisma.walletAccount.findUnique).toHaveBeenCalledWith({
        where: { realm_email: { realm: 'cosmos', email: 'ada@example.com' } },
        select: {
          id: true,
          chain: true,
          address: true,
          backups: {
            select: { chain: true, address: true },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
      // Activity is the account's OWN consumer's, by its wallet keys' name.
      expect(prisma.consumer.findUnique).toHaveBeenCalledWith({
        where: { apisixUsername: 'cosmos_wallet_acc_1' },
        select: { id: true },
      });
      expect(source.recent).toHaveBeenCalledWith(
        'cons_1',
        EXPLORER_ACTIVITY_LIMIT,
      );
      expect(result).toEqual({
        wallets: [
          {
            chain: 'stellar',
            network: 'stellar',
            address: ACCOUNT.address,
            label: null,
            source: 'cosmos-wallet',
          },
          {
            chain: 'monad',
            network: 'monad',
            address: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
            label: null,
            source: 'cosmos-wallet',
          },
          {
            chain: 'arc',
            network: 'arc',
            address: '0xabcdef0123456789abcdef0123456789abcdef01',
            label: null,
            source: 'cosmos-wallet',
          },
          {
            chain: 'solana',
            network: 'solana',
            address: '7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs',
            label: null,
            source: 'cosmos-wallet',
          },
        ],
        activity: [event('e1', '2026-12-01T10:00:00.000Z')],
      });
    });

    it('merges every source newest first and keeps the newest 50', async () => {
      const { service, registry } = setup();
      const older = Array.from({ length: 40 }, (_, i) =>
        event(`a${i}`, new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString()),
      );
      const newer = Array.from({ length: 40 }, (_, i) =>
        event(`b${i}`, new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()),
      );
      registry.register({ key: 'older', recent: () => Promise.resolve(older) });
      registry.register({ key: 'newer', recent: () => Promise.resolve(newer) });

      const { activity } = await service.read(
        BEARER(jwt('RS256', 'k1', claims(), key.privateKey)),
      );

      // e1 (Dec 1, 10:00), the forty of Dec 1 00:xx, then the newest nine of November.
      expect(activity).toHaveLength(EXPLORER_ACTIVITY_LIMIT);
      expect(activity.slice(0, 2).map((a) => a.id)).toEqual(['e1', 'b39']);
      expect(activity[49].id).toBe('a31');
      const times = activity.map((a) => a.createdAt);
      expect([...times].sort().reverse()).toEqual(times);
    });

    it('answers no activity for an account whose keys were never used', async () => {
      const { service, prisma, source } = setup();
      prisma.consumer.findUnique.mockResolvedValue(null);
      const result = await service.read(
        BEARER(jwt('RS256', 'k1', claims(), key.privateKey)),
      );
      expect(result.wallets).toHaveLength(4);
      expect(result.activity).toEqual([]);
      expect(source.recent).not.toHaveBeenCalled();
    });

    it('answers both lists empty when no account uses the email', async () => {
      const { service, prisma } = setup();
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      await expect(
        service.read(BEARER(jwt('RS256', 'k1', claims(), key.privateKey))),
      ).resolves.toEqual({ wallets: [], activity: [] });
      expect(prisma.consumer.findUnique).not.toHaveBeenCalled();
    });

    it('tolerates a clock a few seconds behind the token', async () => {
      const { service } = setup();
      const token = jwt(
        'RS256',
        'k1',
        claims({ exp: now() - 5 }),
        key.privateKey,
      );
      await expect(service.read(BEARER(token))).resolves.toMatchObject({
        wallets: expect.any(Array),
      });
    });
  });

  /* The account-takeover incident came from trusting an address nobody proved. */
  describe('an email the provider did not verify', () => {
    it.each([
      ['false', false],
      ['absent', undefined],
      ['the string "true"', 'true'],
    ])(
      'answers no wallets and never looks the account up (%s)',
      async (_label, verified) => {
        const { service, prisma } = setup();
        const token = jwt(
          'RS256',
          'k1',
          claims({ email_verified: verified }),
          key.privateKey,
        );
        await expect(service.read(BEARER(token))).resolves.toEqual({
          wallets: [],
          activity: [],
        });
        expect(prisma.walletAccount.findUnique).not.toHaveBeenCalled();
        expect(prisma.consumer.findUnique).not.toHaveBeenCalled();
      },
    );
  });

  describe('a token that must be refused, always as 401 invalid_token', () => {
    const invalid = {
      status: 401,
      code: ApiErrorCode.InvalidToken,
      message:
        'The access token is missing, invalid or expired. Sign in again.',
    };

    it.each([
      ['for another audience', claims({ aud: 'some-other-client' })],
      [
        'listing the explorer beside another party it was issued to',
        claims({
          aud: ['some-other-client', CLIENT_ID],
          azp: 'some-other-client',
        }),
      ],
      [
        'from another issuer',
        claims({ iss: 'https://auth.example.com/application/o/wallet/' }),
      ],
      ['expired beyond the skew', claims({ exp: now() - 120 })],
      ['not valid yet', claims({ nbf: now() + 600 })],
      ['issued in the future', claims({ iat: now() + 600 })],
      ['with no email at all', claims({ email: undefined })],
    ])('refuses a token %s', async (_label, body) => {
      const { service, prisma } = setup();
      const token = jwt('RS256', 'k1', body, key.privateKey);
      expect(await refusal(service.read(BEARER(token)))).toEqual(invalid);
      expect(prisma.walletAccount.findUnique).not.toHaveBeenCalled();
    });

    it('refuses alg none, before anything is fetched', async () => {
      const { service, fetchMock } = setup();
      const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims())}.`;
      expect(await refusal(service.read(BEARER(token)))).toEqual(invalid);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    /* The classic: an HMAC "verified" with the public key as its secret. */
    it('refuses HS256 keyed with the published JWK', async () => {
      const { service, fetchMock } = setup();
      const input = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'k1' })}.${b64(claims())}`;
      const mac = createHmac('sha256', JSON.stringify(key.jwk))
        .update(input)
        .digest('base64url');
      expect(await refusal(service.read(BEARER(`${input}.${mac}`)))).toEqual(
        invalid,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses a validly signed ES256 token: the explorer is pinned to RS256', async () => {
      const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const ecJwk = {
        ...(ec.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
        kid: 'k-ec',
        use: 'sig',
      } as Jwk;
      const { service } = setup({ keys: [key.jwk, ecJwk] });
      const token = jwt('ES256', 'k-ec', claims(), ec.privateKey);
      expect(await refusal(service.read(BEARER(token)))).toEqual(invalid);
    });

    it('refuses a token signed by a key the provider does not publish', async () => {
      const { service } = setup();
      const impostor = rsaKey('k1');
      const token = jwt('RS256', 'k1', claims(), impostor.privateKey);
      expect(await refusal(service.read(BEARER(token)))).toEqual(invalid);
    });

    it.each([
      ['no header', undefined],
      ['an empty header', ''],
      ['another scheme', 'Basic dXNlcjpwYXNz'],
      ['a bearer with no token', 'Bearer '],
      ['a token that is not a JWT', 'Bearer not-a-jwt'],
    ])('refuses %s', async (_label, header) => {
      const { service, fetchMock } = setup();
      expect(await refusal(service.read(header))).toEqual(invalid);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('picks up a rotated key: an unseen kid refetches the key set once', async () => {
    const { service, state, fetchMock } = setup();
    // Warm the cache with the first key.
    await service.read(BEARER(jwt('RS256', 'k1', claims(), key.privateKey)));
    const rotated = rsaKey('k2');
    state.keys = [key.jwk, rotated.jwk];
    // Past the refetch floor (OIDC_JWKS_REFRESH_MIN_MS), inside the cache TTL.
    const later = Date.now() + 61_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      const jwksFetches = () =>
        fetchMock.mock.calls.filter(([url]) => url === JWKS_URI).length;
      await expect(
        service.read(BEARER(jwt('RS256', 'k2', claims(), rotated.privateKey))),
      ).resolves.toMatchObject({ wallets: expect.any(Array) });
      expect(jwksFetches()).toBe(2);

      // A burst of invented key ids right after costs the provider nothing more.
      const bogus = jwt('RS256', 'k-made-up', claims(), rotated.privateKey);
      await expect(service.read(BEARER(bogus))).rejects.toMatchObject({
        code: ApiErrorCode.InvalidToken,
      });
      expect(jwksFetches()).toBe(2);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ['neither variable', '', ''],
    ['no client id', ISSUER, ''],
    ['no issuer', '', CLIENT_ID],
  ])(
    'answers 503 explorer_link_disabled with %s, before reading the token',
    async (_label, issuer, clientId) => {
      const { service, fetchMock } = setup({ issuer, clientId });
      expect(await refusal(service.read(undefined))).toMatchObject({
        status: 503,
        code: ApiErrorCode.ExplorerLinkDisabled,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('answers 503 provider_unavailable when the provider’s keys cannot be read', async () => {
    const { service, prisma } = setup({ providerDown: true });
    const token = jwt('RS256', 'k1', claims(), key.privateKey);
    expect(await refusal(service.read(BEARER(token)))).toMatchObject({
      status: 503,
      code: ApiErrorCode.ProviderUnavailable,
    });
    expect(prisma.walletAccount.findUnique).not.toHaveBeenCalled();
  });
});
