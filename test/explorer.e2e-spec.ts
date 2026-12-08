import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * `GET /v1/explorer/account`: what the Cosmos Explorer shows the person signed
 * in to it.
 *
 * The claims this suite pins are the route's wiring: it takes no gateway secret
 * and no API key (the explorer's own access token is its whole authority), it
 * resolves no consumer from what a client sends, it refuses a bad token with a
 * bare `401 invalid_token`, it answers `no-store`, and it is budgeted. The token
 * rules themselves are the unit spec's (`explorer-account.service.spec.ts`).
 */
describe('Explorer account (e2e)', () => {
  let app: INestApplication;
  let fetchSpy: jest.SpyInstance;

  // test/setup-env.ts pins these, so the route is enabled in every suite.
  const ISSUER = process.env.EXPLORER_OIDC_ISSUER as string;
  const CLIENT_ID = process.env.EXPLORER_OIDC_CLIENT_ID as string;
  const ACCOUNT_ADDRESS =
    'GARMB7W3FCR3GKIM3FLWVJASC2PUZ4VHUJZTNJVWWKNTCJNKO6TBCT76';
  const HASH = 'c'.repeat(64);
  const AT = new Date('2026-12-01T12:00:00.000Z');

  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = {
    ...(pair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid: 'e2e-k1',
    use: 'sig',
    alg: 'RS256',
  };

  const b64 = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString('base64url');
  const jwt = (
    claims: Record<string, unknown>,
    key: KeyObject = pair.privateKey,
  ) => {
    const input = Buffer.from(
      `${b64({ alg: 'RS256', typ: 'JWT', kid: jwk.kid })}.${b64(claims)}`,
    );
    return `${input.toString()}.${sign('sha256', input, key).toString('base64url')}`;
  };
  const now = () => Math.floor(Date.now() / 1000);
  const claims = (over: Record<string, unknown> = {}) => ({
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: '0f2c7d4e-6a1b-4c3d-8e9f-a0b1c2d3e4f5',
    email: 'ada@example.com',
    email_verified: true,
    iat: now() - 5,
    exp: now() + 300,
    ...over,
  });

  const counters = new Map<string, number>();
  const table = (rows: unknown[] = []) => ({
    findMany: jest.fn().mockResolvedValue(rows),
  });

  const prismaMock: any = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    // The rate-limit counter.
    $queryRaw: jest.fn((_parts: unknown, key: string, windowStart: Date) => {
      const bucket = `${key}|${windowStart.getTime()}`;
      const next = (counters.get(bucket) ?? 0) + 1;
      counters.set(bucket, next);
      return Promise.resolve([{ count: next }]);
    }),
    consumer: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
    walletAccount: { findUnique: jest.fn() },
    swap: table(),
    chainSwap: table(),
    crossChainSwap: table(),
    usdt0Transfer: table(),
    paymentIntent: table(),
    liquidityPoolOperation: table(),
    p2pRampSession: table(),
    protectedPayment: table(),
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    webhookEndpoint: { findMany: jest.fn().mockResolvedValue([]) },
  };

  beforeAll(async () => {
    const realFetch = global.fetch;
    const answers: Record<string, unknown> = {
      [`${ISSUER}.well-known/openid-configuration`]: {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}authorize/`,
        token_endpoint: `${ISSUER}token/`,
        jwks_uri: `${ISSUER}jwks/`,
      },
      [`${ISSUER}jwks/`]: { keys: [jwk] },
    };
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!(url in answers)) return realFetch(input, init);
        return new Response(JSON.stringify(answers[url]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .compile();

    app = moduleRef.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterAll(async () => {
    fetchSpy.mockRestore();
    await app.close();
  });

  beforeEach(() => {
    counters.clear();
    jest.clearAllMocks();
    prismaMock.walletAccount.findUnique.mockResolvedValue({
      id: 'wa_1',
      chain: 'stellar',
      address: ACCOUNT_ADDRESS,
      backups: [{ chain: 'stellar', address: ACCOUNT_ADDRESS }],
    });
    prismaMock.consumer.findUnique.mockResolvedValue({ id: 'cons_wa_1' });
    prismaMock.swap.findMany.mockResolvedValue([
      {
        id: 'sw_1',
        network: 'public',
        sendAsset: 'native',
        sendAmount: '25',
        status: 'SUCCEEDED',
        txHash: HASH,
        createdAt: AT,
      },
    ]);
  });

  const http = () => app.getHttpServer();
  const account = (token?: string) => {
    const req = request(http()).get('/v1/explorer/account');
    return token ? req.set('authorization', `Bearer ${token}`) : req;
  };

  it('answers the signed-in person’s wallets and activity, no-store, with no gateway secret', async () => {
    const res = await account(jwt(claims())).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['ratelimit-limit']).toBeDefined();
    expect(res.body).toEqual({
      wallets: [
        {
          chain: 'stellar',
          network: 'stellar',
          address: ACCOUNT_ADDRESS,
          label: null,
          source: 'cosmos-wallet',
        },
      ],
      activity: [
        {
          id: 'sw_1',
          product: 'swaps',
          kind: 'swap',
          network: 'stellar',
          txHash: HASH,
          amount: '25',
          asset: 'XLM',
          status: 'succeeded',
          createdAt: '2026-12-01T12:00:00.000Z',
        },
      ],
    });
    // The account's own consumer, by the wallet account's id.
    expect(prismaMock.consumer.findUnique).toHaveBeenCalledWith({
      where: { apisixUsername: 'cosmos_wallet_wa_1' },
      select: { id: true },
    });
    expect(prismaMock.swap.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { consumerId: 'cons_wa_1' } }),
    );
  });

  it('refuses a request with no token with a bare 401 invalid_token', async () => {
    const res = await account().expect(401);
    expect(res.body).toMatchObject({
      statusCode: 401,
      code: 'invalid_token',
      message:
        'The access token is missing, invalid or expired. Sign in again.',
    });
    expect(prismaMock.walletAccount.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['another client’s token', { aud: 'some-other-client' }],
    ['another issuer’s token', { iss: 'https://auth.example.test/other/' }],
    ['an expired token', { iat: now() - 900, exp: now() - 600 }],
  ])('refuses %s the same way, saying nothing more', async (_, over) => {
    const res = await account(jwt(claims(over))).expect(401);
    expect(res.body.code).toBe('invalid_token');
    expect(res.body.message).toBe(
      'The access token is missing, invalid or expired. Sign in again.',
    );
    expect(prismaMock.walletAccount.findUnique).not.toHaveBeenCalled();
  });

  it('refuses a token signed by a key the provider does not publish', async () => {
    const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await account(jwt(claims(), stranger.privateKey)).expect(401);
  });

  it('reads no account for an email the provider did not verify', async () => {
    const res = await account(jwt(claims({ email_verified: false }))).expect(
      200,
    );
    expect(res.body).toEqual({ wallets: [], activity: [] });
    expect(prismaMock.walletAccount.findUnique).not.toHaveBeenCalled();
  });

  it('resolves no consumer from the headers, even when a client claims one', async () => {
    await account(jwt(claims()))
      .set('x-consumer-username', 'cosmos_u1')
      .set('x-consumer-role', 'admin')
      .expect(200);
    expect(prismaMock.consumer.upsert).not.toHaveBeenCalled();
    // The account comes from the token's email, never a header.
    expect(prismaMock.walletAccount.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { realm_email: { realm: 'cosmos', email: 'ada@example.com' } },
      }),
    );
  });

  it('is budgeted per client', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([{ count: 100_000 }]);
    const res = await account(jwt(claims())).expect(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(prismaMock.walletAccount.findUnique).not.toHaveBeenCalled();
  });
});
