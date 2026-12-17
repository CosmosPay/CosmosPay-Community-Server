import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { AppModule } from '@/app.module';
import { encodeBase58 } from '@/chains/chain-address';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { PrismaService } from '@/prisma/prisma.service';
import { CALLBACK_PAGE_CSP } from '@/wallet-auth/wallet-auth-page';
import { addressesMessage } from '@/wallet-auth/wallet-auth-core';
import { CALLBACK_CLOSE_SCRIPT } from '@/wallet-auth/wallet-auth.constants';

/**
 * What stands in front of the wallet sign-in routes.
 *
 * The claim this suite exists to prove is the one the module is designed
 * around: the OAuth callback is reachable by a BROWSER with no credential at
 * all, and every other route is reachable by a wallet holding the SHARED public
 * key — the credential a wallet has before it has an account. Get either wrong
 * and the feature is either unreachable or open.
 *
 * The three failures it pins:
 *
 *  - the callback answering only with a gateway key, which a navigation cannot
 *    present, so the flow dies silently at the redirect;
 *  - the sign-in routes refusing the public key, which would make signing in
 *    require the account that signing in exists to create;
 *  - the callback leaking the identity into the page, which would hand it to a
 *    browser this service does not control instead of to the device holding the
 *    PKCE verifier.
 */
describe('Wallet sign-in guards (e2e)', () => {
  let app: INestApplication;
  const SECRET = 'topsecret-topsecret-topsecret-topsecret';
  const counters = new Map<string, number>();

  const prismaMock: any = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    $transaction: async (arg: any) =>
      typeof arg === 'function' ? arg(prismaMock) : Promise.all(arg),
    $queryRaw: jest.fn((_parts: unknown, key: string, windowStart: Date) => {
      const bucket = `${key}|${windowStart.getTime()}`;
      const next = (counters.get(bucket) ?? 0) + 1;
      counters.set(bucket, next);
      return Promise.resolve([{ count: next }]);
    }),
    consumer: {
      upsert: jest
        .fn()
        .mockResolvedValue({ id: 'consumer_1', apisixUsername: 'cosmos_u1' }),
    },
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    webhookEndpoint: { findMany: jest.fn().mockResolvedValue([]) },
    walletAuthHandshake: {
      create: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    walletLoginCode: {
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    walletAccount: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({ id: 'acc_1' }),
    },
    walletAccountAddress: {
      upsert: jest.fn((args: unknown) => Promise.resolve(args)),
    },
    walletBackup: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
    },
    walletApp: { findUnique: jest.fn().mockResolvedValue(null) },
  };

  beforeAll(async () => {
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
    // The same filter main.ts installs: without it the error envelope in these
    // assertions is not the one an integrator receives.
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    counters.clear();
    prismaMock.walletAuthHandshake.findUnique.mockClear();
    prismaMock.walletAuthHandshake.create.mockClear();
    prismaMock.walletAccount.findMany.mockClear();
    prismaMock.walletAccountAddress.upsert.mockClear();
  });

  const http = () => app.getHttpServer();

  /**
   * A wallet with no account: the SHARED public key.
   *
   * Both signals PublicKeyGuard looks at are set — the configured consumer name
   * and the forwarded role — because it matches on either alone and a test that
   * set only one would pass while the other was broken.
   */
  const asPublicKey = (r: request.Test) =>
    r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', 'cosmos_public')
      .set('x-consumer-role', 'public')
      .set('x-consumer-permissions', 'payments:read,payments:write');

  /** An ordinary account key. */
  const asAccountKey = (r: request.Test) =>
    r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', 'cosmos_u1')
      .set('x-consumer-role', 'admin');

  describe('the OAuth callback', () => {
    const path = '/v1/wallet/auth/oauth/callback/google';

    it('answers a browser that presents no credential at all', async () => {
      // No gateway secret, no consumer, no key — exactly what a redirect from
      // Google carries.
      const res = await request(http()).get(`${path}?state=nope`).expect(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
    });

    it('never puts an identity or a token in the page', async () => {
      prismaMock.walletAuthHandshake.findUnique.mockResolvedValueOnce({
        state: 'st',
        realm: 'cosmos',
        provider: 'GOOGLE',
        codeChallenge: 'c',
        status: 'AUTHORIZED',
        email: 'ada@example.com',
        name: 'Ada',
        avatar: null,
        subject: '123',
        expiresAt: new Date(Date.now() + 60_000),
      });

      const res = await request(http()).get(`${path}?state=st`).expect(200);

      expect(res.text).not.toContain('ada@example.com');
      expect(res.text).not.toContain('sessionToken');
      // Inert: the only script is the one that closes the window, the CSP allows
      // exactly that script by hash, and nothing can be loaded from anywhere.
      expect(res.text.match(/<script/gi)).toEqual(['<script']);
      expect(res.text).toContain(`<script>${CALLBACK_CLOSE_SCRIPT}</script>`);
      expect(res.headers['content-security-policy']).toBe(CALLBACK_PAGE_CSP);
      expect(res.text).not.toMatch(/\b(src|href)=/i);
    });

    it('renders a page rather than an error, because the reader is a person', async () => {
      const res = await request(http()).get(`${path}?state=nope`).expect(200);
      expect(res.text).toContain('Start again from your wallet');
      // No consumer is read on a public route, so nothing here can 401/403.
      expect(res.text).not.toContain('no_authenticated_consumer');
    });

    /* A native wallet's auth session closes only on the wallet's own URL. */
    it('sends the browser back to an allowlisted returnTo with only the state', async () => {
      prismaMock.walletAuthHandshake.findUnique.mockResolvedValueOnce({
        state: 'st',
        realm: 'cosmos',
        provider: 'GOOGLE',
        codeChallenge: 'c',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
        returnTo: 'cosmoswallet://auth/done',
      });

      const res = await request(http())
        .get(`${path}?state=st&error=access_denied`)
        .expect(302);

      expect(res.headers.location).toBe(
        'cosmoswallet://auth/done?state=st&error=denied',
      );
    });

    /* Whatever the row says, only the deployment's list is ever redirected to. */
    it('renders the page for a returnTo the deployment does not list', async () => {
      prismaMock.walletAuthHandshake.findUnique.mockResolvedValueOnce({
        state: 'st',
        realm: 'cosmos',
        provider: 'GOOGLE',
        codeChallenge: 'c',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
        returnTo: 'https://evil.example.com/done',
      });

      const res = await request(http())
        .get(`${path}?state=st&error=access_denied`)
        .expect(200);

      expect(res.headers.location).toBeUndefined();
      expect(res.headers['content-type']).toMatch(/text\/html/);
    });
  });

  describe('the wallet routes', () => {
    it('admits the shared public key, which is all a wallet has before it has an account', async () => {
      const res = await asPublicKey(
        request(http()).get('/v1/wallet/auth/providers'),
      ).expect(200);
      // No Authentik in this suite, so there are no second factors to manage.
      expect(res.body.mfaSettingsUrl).toBeNull();
    });

    it('admits an account key too', async () => {
      await asAccountKey(
        request(http()).get('/v1/wallet/auth/providers'),
      ).expect(200);
    });

    it('refuses a call that did not come through the gateway', async () => {
      const res = await request(http())
        .get('/v1/wallet/auth/providers')
        .set('x-consumer-username', 'cosmos_u1')
        .expect(403);
      expect(res.body.code).toBe('gateway_required');
    });

    it('validates the body before it touches the database', async () => {
      const res = await asPublicKey(
        request(http()).post('/v1/wallet/auth/oauth/authorize').send({
          provider: 'myspace',
          codeChallenge: 'short',
          codeChallengeMethod: 'S256',
        }),
      ).expect(400);

      expect(res.body.code).toBe('validation_failed');
      expect(prismaMock.walletAuthHandshake.create).not.toHaveBeenCalled();
    });

    it('refuses an oversized returnTo before it touches the database', async () => {
      const res = await asPublicKey(
        request(http())
          .post('/v1/wallet/auth/oauth/authorize')
          .send({
            provider: 'google',
            codeChallenge: 'c'.repeat(43),
            codeChallengeMethod: 'S256',
            returnTo: `cosmoswallet://auth/${'x'.repeat(600)}`,
          }),
      ).expect(400);

      expect(res.body.code).toBe('validation_failed');
      expect(prismaMock.walletAuthHandshake.create).not.toHaveBeenCalled();
    });

    it('refuses a finish with no bearer token before verifying anything', async () => {
      const res = await asPublicKey(
        request(http()).post('/v1/wallet/auth/finish').send({
          stellarAddress:
            'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
          signedAt: '2026-01-02T03:04:05Z',
          signature: 'AAAA',
        }),
      ).expect(401);

      expect(res.body.code).toBe('wallet_session_invalid');
      expect(res.body.message).toContain('X-Wallet-Session');
      expect(prismaMock.walletAccount.upsert).not.toHaveBeenCalled();
    });

    /* Through APISIX `Authorization` is stripped, so X-Wallet-Session is the
       only place a session token can arrive. A token there must be judged on
       its merits — refused as expired — not refused as missing. */
    it('reads the session token from X-Wallet-Session', async () => {
      const res = await asPublicKey(
        request(http())
          .post('/v1/wallet/auth/finish')
          .set('x-wallet-session', 'v1.not-a-real-session-token')
          .send({
            stellarAddress:
              'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
            signedAt: '2026-01-02T03:04:05Z',
            signature: 'AAAA',
          }),
      );

      expect(res.status).toBe(401);
      expect(res.body.message).toBe('This sign-in has expired. Start again.');
    });
  });

  /* PUT /v1/wallet/addresses: no session, the signatures are the credential, so
     the shared public key must reach it, and nothing reaches the database before
     the body is valid and every key signed. */
  describe('the wallet addresses', () => {
    const path = '/v1/wallet/addresses';
    const account = Keypair.random();
    const solana = Keypair.random();
    const solanaAddress = encodeBase58(solana.rawPublicKey());

    /** A body the account and its Solana address both really signed. */
    const signedBody = () => {
      const signedAt = new Date().toISOString();
      const message = addressesMessage(
        account.publicKey(),
        [{ chain: 'solana', address: solanaAddress }],
        signedAt,
      );
      return {
        account: account.publicKey(),
        signedAt,
        signature: Buffer.from(account.sign(Buffer.from(message))).toString(
          'base64',
        ),
        addresses: [
          {
            chain: 'solana',
            address: solanaAddress,
            signature: encodeBase58(solana.sign(Buffer.from(message))),
          },
        ],
      };
    };

    it('admits the shared public key and stores a list every key signed', async () => {
      prismaMock.walletAccount.findMany.mockResolvedValueOnce([
        { id: 'acc_1' },
      ]);
      const res = await asPublicKey(
        request(http()).put(path).send(signedBody()),
      ).expect(200);

      expect(res.body).toEqual({ stored: 1 });
      expect(prismaMock.walletAccountAddress.upsert).toHaveBeenCalledWith({
        where: {
          walletAccountId_chain: { walletAccountId: 'acc_1', chain: 'solana' },
        },
        create: {
          walletAccountId: 'acc_1',
          chain: 'solana',
          address: solanaAddress,
        },
        update: { address: solanaAddress },
      });
    });

    it('refuses the whole list when one address did not sign it', async () => {
      const body = signedBody();
      body.addresses[0].signature = encodeBase58(
        Keypair.random().sign(Buffer.from('anything')),
      );
      const res = await asPublicKey(
        request(http()).put(path).send(body),
      ).expect(400);

      expect(res.body.code).toBe('wallet_signature_invalid');
      expect(prismaMock.walletAccount.findMany).not.toHaveBeenCalled();
      expect(prismaMock.walletAccountAddress.upsert).not.toHaveBeenCalled();
    });

    it('answers 404 for a wallet with no account, after the signatures', async () => {
      const res = await asPublicKey(
        request(http()).put(path).send(signedBody()),
      ).expect(404);

      expect(res.body.code).toBe('wallet_account_mismatch');
      expect(prismaMock.walletAccountAddress.upsert).not.toHaveBeenCalled();
    });

    it('refuses a call that did not come through the gateway', async () => {
      const res = await request(http())
        .put(path)
        .set('x-consumer-username', 'cosmos_public')
        .send(signedBody())
        .expect(403);
      expect(res.body.code).toBe('gateway_required');
    });

    it('refuses a key without payments:write', async () => {
      const res = await request(http())
        .put(path)
        .set('x-gateway-secret', SECRET)
        .set('x-consumer-username', 'cosmos_public')
        .set('x-consumer-role', 'public')
        .set('x-consumer-permissions', 'payments:read')
        .send(signedBody())
        .expect(403);
      expect(res.body.code).toBe('insufficient_scope');
    });

    const invalid: [string, (body: any) => unknown][] = [
      ['a chain listed twice', (b) => [...b.addresses, b.addresses[0]]],
      ['an empty list', () => []],
      [
        'more entries than the ceiling',
        (b) => Array.from({ length: 9 }, () => b.addresses[0]),
      ],
      [
        'an address that is not one on its chain',
        (b) => [{ ...b.addresses[0], address: account.publicKey() }],
      ],
      [
        'a chain the wallet does not derive',
        (b) => [{ ...b.addresses[0], chain: 'bitcoin' }],
      ],
      [
        'an entry with no signature',
        (b) => [{ chain: 'solana', address: b.addresses[0].address }],
      ],
    ];
    for (const [label, addresses] of invalid) {
      it(`refuses ${label} before verifying anything`, async () => {
        const body = signedBody();
        const res = await asPublicKey(
          request(http())
            .put(path)
            .send({ ...body, addresses: addresses(body) }),
        ).expect(400);
        expect(res.body.code).toBe('validation_failed');
        expect(prismaMock.walletAccount.findMany).not.toHaveBeenCalled();
      });
    }

    it('refuses a field the contract does not name', async () => {
      const res = await asPublicKey(
        request(http())
          .put(path)
          .send({ ...signedBody(), email: 'ada@example.com' }),
      ).expect(400);
      expect(res.body.code).toBe('validation_failed');
    });
  });

  describe('the app a sign-in is for', () => {
    const STATE = 'a-state-the-provider-page-read-from-its-url';
    const path = `/v1/wallet/auth/oauth/session/${STATE}/app`;
    const APP_ID = 'app_0123456789abcdef01234567';

    beforeEach(() => {
      prismaMock.walletApp.findUnique.mockReset().mockResolvedValue(null);
    });

    it('admits the shared public key, which is all the provider page has', async () => {
      const res = await asPublicKey(request(http()).get(path)).expect(200);
      // Unknown state: no app, the same answer as the Cosmos Pay Wallet's own.
      expect(res.body).toEqual({ app: null });
      expect(prismaMock.walletAuthHandshake.findUnique).toHaveBeenCalledWith({
        where: { state: STATE },
        select: { realm: true, status: true, expiresAt: true },
      });
    });

    it('names a pending sign-in’s app, with its logo only from the proven origin', async () => {
      prismaMock.walletAuthHandshake.findUnique.mockResolvedValueOnce({
        realm: APP_ID,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
      });
      prismaMock.walletApp.findUnique.mockResolvedValueOnce({
        name: 'Acme',
        logoUrl: 'https://acme.example/logo.png',
        logoVerifiedOrigin: 'https://acme.example',
        status: 'ACTIVE',
      });
      const res = await asPublicKey(request(http()).get(path)).expect(200);
      expect(res.body).toEqual({
        app: { name: 'Acme', logoUrl: 'https://acme.example/logo.png' },
      });
    });

    it('refuses a call that did not come through the gateway', async () => {
      const res = await request(http())
        .get(path)
        .set('x-consumer-username', 'cosmos_public')
        .expect(403);
      expect(res.body.code).toBe('gateway_required');
      expect(prismaMock.walletAuthHandshake.findUnique).not.toHaveBeenCalled();
    });

    it('refuses a key without payments:read', async () => {
      const res = await request(http())
        .get(path)
        .set('x-gateway-secret', SECRET)
        .set('x-consumer-username', 'cosmos_public')
        .set('x-consumer-role', 'public')
        .set('x-consumer-permissions', 'payments:write')
        .expect(403);
      expect(res.body.code).toBe('insufficient_scope');
    });
  });
});
