import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { signConsoleMarker } from '@/admin/console-marker';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * What stands in front of wallet apps.
 *
 *  - The registry (`/v1/wallet-apps`) is an organization's: never the shared
 *    public key, never a key with no organization, never another organization's
 *    rows.
 *  - Each app's key set is `@Public()`: a developer's backend fetches it with no
 *    key, and only its own app's.
 *  - The shared app review (`/v1/admin/wallet-apps`) is the platform console's:
 *    never an organization's key.
 *  - The sign-in routes take `X-Cosmos-App` with the shared public key, and only
 *    from one of the app's origins.
 */
describe('Wallet apps (e2e)', () => {
  let app: INestApplication;
  const SECRET = 'topsecret-topsecret-topsecret-topsecret';
  const APP_ID = 'app_0123456789abcdef01234567';
  const counters = new Map<string, number>();

  const appRow = {
    id: APP_ID,
    name: 'Acme',
    logoUrl: null,
    logoVerifiedOrigin: null,
    mode: 'ISOLATED',
    allowedOrigins: ['https://acme.example'],
    returnUrls: [],
    methods: ['google', 'email'],
    chains: ['stellar'],
    status: 'ACTIVE',
    review: null,
    reviewRequest: null,
    reviewNote: null,
    reviewedAt: null,
    reviewedBy: null,
    oauthClients: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const sharedRow = {
    ...appRow,
    organizationId: 'org_1',
    mode: 'SHARED',
    review: 'PENDING',
    reviewRequest: 'A loyalty program for our members.',
  };
  // The keys the app's key set reads and its first sign-in makes.
  const keys: any[] = [];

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
    walletApp: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue(appRow),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([appRow]),
      findUnique: jest.fn().mockResolvedValue(appRow),
      update: jest.fn().mockResolvedValue(appRow),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(sharedRow),
      groupBy: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValue(appRow),
    },
    walletAppKey: {
      findFirst: jest.fn(() =>
        Promise.resolve(keys.find((k) => k.status === 'ACTIVE') ?? null),
      ),
      findMany: jest.fn(() => Promise.resolve(keys)),
      create: jest.fn(({ data }: any) => {
        const row = { status: 'ACTIVE', createdAt: new Date(), ...data };
        keys.push(row);
        return Promise.resolve(row);
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    walletAppOAuthClient: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    adminAuditLog: { create: jest.fn().mockResolvedValue({}) },
    walletLoginCode: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    walletAuthHandshake: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    walletAppUser: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({ id: 'appuser_1' }),
    },
    walletAccount: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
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
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    counters.clear();
    prismaMock.walletApp.findMany.mockClear();
    prismaMock.walletApp.findFirst.mockClear();
    prismaMock.walletApp.create.mockClear();
    prismaMock.walletApp.delete.mockClear();
    prismaMock.walletApp.update.mockClear();
    prismaMock.walletApp.updateMany.mockClear();
    prismaMock.walletAccount.deleteMany.mockClear();
    prismaMock.walletAppKey.create.mockClear();
    prismaMock.walletAppOAuthClient.upsert.mockClear();
    prismaMock.adminAuditLog.create.mockClear();
  });

  const http = () => app.getHttpServer();

  const asPublicKey = (r: request.Test) =>
    r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', 'cosmos_public')
      .set('x-consumer-role', 'public')
      .set('x-consumer-permissions', 'payments:read,payments:write');

  const asOrgKey = (r: request.Test, org: string | null = 'org_1') => {
    const req = r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', 'cosmos_u1')
      .set('x-consumer-role', 'admin');
    return org ? req.set('x-consumer-org', org) : req;
  };

  /** The platform console, acting for a signed-in owner. */
  const asConsole = (r: request.Test) =>
    r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', 'cosmos_owner')
      .set('x-cosmos-internal', signConsoleMarker(SECRET, Date.now()))
      .set('x-cosmos-admin-role', 'owner');

  describe('an app’s key set', () => {
    it('answers with no credential at all, cacheable, public keys only', async () => {
      const res = await request(http())
        .get(`/v1/wallet-apps/jwks/${APP_ID}`)
        .expect(200);
      expect(res.body.keys).toHaveLength(1);
      expect(res.body.keys[0]).toMatchObject({ kty: 'OKP', alg: 'EdDSA' });
      expect(res.body.keys[0]).not.toHaveProperty('d');
      expect(res.headers['cache-control']).toMatch(/max-age=\d+/);
      // Its seed is stored sealed, never in the clear.
      expect(keys[0].sealedSeed).toMatch(/^enc1:/);
    });

    it('is a 404 for an app that does not exist', async () => {
      prismaMock.walletApp.findUnique.mockResolvedValueOnce(null);
      await request(http())
        .get('/v1/wallet-apps/jwks/app_ffffffffffffffffffffffff')
        .expect(404);
    });

    it('is no longer served at one key set for every app', async () => {
      await request(http()).get('/v1/wallet-apps/jwks.json').expect(403);
    });
  });

  describe('the registry', () => {
    it('refuses the shared public key', async () => {
      await asPublicKey(request(http()).get('/v1/wallet-apps')).expect(403);
      await asPublicKey(
        request(http())
          .post('/v1/wallet-apps')
          .send({
            name: 'x',
            mode: 'isolated',
            allowedOrigins: ['https://x.example'],
            methods: ['email'],
          }),
      ).expect(403);
      expect(prismaMock.walletApp.create).not.toHaveBeenCalled();
    });

    it('refuses a call that did not come through the gateway', async () => {
      await request(http())
        .get('/v1/wallet-apps')
        .set('x-consumer-username', 'cosmos_u1')
        .set('x-consumer-org', 'org_1')
        .expect(403);
    });

    it('refuses a key with no organization', async () => {
      const res = await asOrgKey(
        request(http()).get('/v1/wallet-apps'),
        null,
      ).expect(403);
      expect(res.body.code).toBe('wallet_app_organization_required');
    });

    it('lists only the forwarded organization’s apps', async () => {
      const res = await asOrgKey(request(http()).get('/v1/wallet-apps')).expect(
        200,
      );
      expect(prismaMock.walletApp.findMany.mock.calls[0][0].where).toEqual({
        organizationId: 'org_1',
      });
      expect(res.body.data[0]).not.toHaveProperty('organizationId');
    });

    it('answers another organization’s app as missing', async () => {
      await asOrgKey(request(http()).get(`/v1/wallet-apps/${APP_ID}`)).expect(
        404,
      );
    });

    it('validates a new app before it touches the database', async () => {
      await asOrgKey(
        request(http())
          .post('/v1/wallet-apps')
          .send({
            name: 'Acme',
            mode: 'isolated',
            allowedOrigins: ['https://acme.example'],
            methods: ['myspace'],
          }),
      ).expect(400);
      await asOrgKey(
        request(http())
          .post('/v1/wallet-apps')
          .send({
            name: 'Acme\r\nBcc: x@y.z',
            mode: 'isolated',
            allowedOrigins: ['https://acme.example'],
            methods: ['email'],
          }),
      ).expect(400);
      // A chain the service has no wallets on, the same one twice, or none at all.
      for (const chains of [['bitcoin'], ['solana', 'solana'], []]) {
        await asOrgKey(
          request(http())
            .post('/v1/wallet-apps')
            .send({
              name: 'Acme',
              mode: 'isolated',
              allowedOrigins: ['https://acme.example'],
              methods: ['email'],
              chains,
            }),
        ).expect(400);
      }
      expect(prismaMock.walletApp.create).not.toHaveBeenCalled();
    });
  });

  describe('a shared app', () => {
    it('cannot be created without telling Cosmos why', async () => {
      await asOrgKey(
        request(http())
          .post('/v1/wallet-apps')
          .send({
            name: 'Acme',
            mode: 'shared',
            allowedOrigins: ['https://acme.example'],
            methods: ['email'],
          }),
      ).expect(400);
      expect(prismaMock.walletApp.create).not.toHaveBeenCalled();
    });

    it('is created waiting for Cosmos’s review', async () => {
      prismaMock.walletApp.create.mockResolvedValueOnce(sharedRow);
      const res = await asOrgKey(
        request(http())
          .post('/v1/wallet-apps')
          .send({
            name: 'Acme',
            mode: 'shared',
            allowedOrigins: ['https://acme.example'],
            methods: ['email'],
            reviewRequest: 'A loyalty program for our members.',
          }),
      ).expect(201);
      expect(prismaMock.walletApp.create.mock.calls[0][0].data).toMatchObject({
        review: 'PENDING',
        reviewRequest: 'A loyalty program for our members.',
      });
      expect(res.body.review).toMatchObject({ status: 'pending' });
      expect(res.body).not.toHaveProperty('reviewRequest');
    });

    it('signs nobody in before the approval, saying so', async () => {
      prismaMock.walletApp.findUnique.mockResolvedValueOnce(sharedRow);
      const res = await asPublicKey(
        request(http())
          .get('/v1/wallet/auth/providers')
          .set('x-cosmos-app', APP_ID)
          .set('origin', 'https://acme.example'),
      ).expect(403);
      expect(res.body.code).toBe('wallet_app_not_approved');
    });
  });

  describe('the shared app review', () => {
    it('is closed to an organization’s key, even an admin’s', async () => {
      await asOrgKey(request(http()).get('/v1/admin/wallet-apps')).expect(403);
      await asOrgKey(
        request(http()).post(`/v1/admin/wallet-apps/${APP_ID}/approve`),
      ).expect(403);
      expect(prismaMock.walletApp.updateMany).not.toHaveBeenCalled();
    });

    it('lists shared apps for the console', async () => {
      prismaMock.walletApp.findMany.mockResolvedValueOnce([sharedRow]);
      const res = await asConsole(
        request(http()).get('/v1/admin/wallet-apps?review=pending'),
      ).expect(200);
      expect(res.body.data[0]).toMatchObject({
        id: APP_ID,
        organizationId: 'org_1',
        review: { status: 'pending' },
      });
    });

    it('refuses an unknown review filter', async () => {
      await asConsole(
        request(http()).get('/v1/admin/wallet-apps?review=maybe'),
      ).expect(400);
    });

    it('approves from the console, audited under the console account', async () => {
      prismaMock.walletApp.findUnique.mockResolvedValueOnce(sharedRow);
      await asConsole(
        request(http())
          .post(`/v1/admin/wallet-apps/${APP_ID}/approve`)
          .send({}),
      ).expect(200);
      expect(
        prismaMock.walletApp.updateMany.mock.calls[0][0].data,
      ).toMatchObject({ review: 'APPROVED' });
      expect(prismaMock.adminAuditLog.create).toHaveBeenCalled();
    });

    it('needs a reason to reject', async () => {
      await asConsole(
        request(http()).post(`/v1/admin/wallet-apps/${APP_ID}/reject`).send({}),
      ).expect(400);
      expect(prismaMock.walletApp.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('keys and OAuth clients', () => {
    it('rotates only the organization’s own app, never with the public key', async () => {
      await asPublicKey(
        request(http()).post(`/v1/wallet-apps/${APP_ID}/keys/rotate`),
      ).expect(403);
      await asOrgKey(
        request(http()).post(`/v1/wallet-apps/${APP_ID}/keys/rotate`).send({}),
      ).expect(404);
      expect(prismaMock.walletAppKey.create).not.toHaveBeenCalled();
    });

    it('rotates the organization’s app', async () => {
      prismaMock.walletApp.findFirst.mockResolvedValueOnce(appRow);
      const res = await asOrgKey(
        request(http())
          .post(`/v1/wallet-apps/${APP_ID}/keys/rotate`)
          .send({ revokePrevious: false }),
      ).expect(200);
      expect(prismaMock.walletAppKey.create).toHaveBeenCalledTimes(1);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('takes OAuth clients for Google and GitHub only, with both values', async () => {
      prismaMock.walletApp.findFirst.mockResolvedValue(appRow);
      await asOrgKey(
        request(http())
          .put(`/v1/wallet-apps/${APP_ID}/oauth/google`)
          .send({ clientId: 'gid' }),
      ).expect(400);
      await asOrgKey(
        request(http())
          .put(`/v1/wallet-apps/${APP_ID}/oauth/x`)
          .send({ clientId: 'gid', clientSecret: 'gsecret' }),
      ).expect(400);
      prismaMock.walletApp.findFirst.mockResolvedValue(null);
      expect(prismaMock.walletAppOAuthClient.upsert).not.toHaveBeenCalled();
    });

    it('is unavailable where Authentik’s API is not configured', async () => {
      prismaMock.walletApp.findFirst.mockResolvedValueOnce(appRow);
      const res = await asOrgKey(
        request(http())
          .put(`/v1/wallet-apps/${APP_ID}/oauth/google`)
          .send({ clientId: 'gid', clientSecret: 'gsecret' }),
      ).expect(503);
      expect(res.body.code).toBe('misconfigured');
      expect(prismaMock.walletAppOAuthClient.upsert).not.toHaveBeenCalled();
    });
  });

  describe('deleting an app', () => {
    it('refuses the shared public key', async () => {
      await asPublicKey(
        request(http()).delete(`/v1/wallet-apps/${APP_ID}`),
      ).expect(403);
      expect(prismaMock.walletApp.delete).not.toHaveBeenCalled();
    });

    it('answers another organization’s app as missing and deletes nothing', async () => {
      await asOrgKey(
        request(http()).delete(`/v1/wallet-apps/${APP_ID}`),
      ).expect(404);
      expect(prismaMock.walletApp.delete).not.toHaveBeenCalled();
      expect(prismaMock.walletAccount.deleteMany).not.toHaveBeenCalled();
    });

    it('deletes the organization’s own app with its realm', async () => {
      prismaMock.walletApp.findFirst.mockResolvedValueOnce(appRow);
      const res = await asOrgKey(
        request(http()).delete(`/v1/wallet-apps/${APP_ID}`),
      ).expect(200);
      expect(res.body).toEqual({ id: APP_ID, deleted: true });
      expect(prismaMock.walletApp.findFirst.mock.calls[0][0].where).toEqual({
        id: APP_ID,
        organizationId: 'org_1',
      });
      expect(prismaMock.walletAccount.deleteMany).toHaveBeenCalledWith({
        where: { realm: APP_ID },
      });
      expect(prismaMock.walletApp.delete).toHaveBeenCalledWith({
        where: { id: APP_ID },
      });
    });
  });

  describe('sign-in inside an app', () => {
    it('admits the shared public key from one of the app’s origins', async () => {
      const res = await asPublicKey(
        request(http())
          .get('/v1/wallet/auth/providers')
          .set('x-cosmos-app', APP_ID)
          .set('origin', 'https://acme.example'),
      ).expect(200);
      expect(res.body.mfaSettingsUrl).toBeNull();
    });

    it('refuses any other page', async () => {
      const res = await asPublicKey(
        request(http())
          .get('/v1/wallet/auth/providers')
          .set('x-cosmos-app', APP_ID)
          .set('origin', 'https://phish.example'),
      ).expect(403);
      expect(res.body.code).toBe('wallet_app_origin_not_allowed');
    });

    it('refuses the addresses of an app’s wallet from any other page', async () => {
      const res = await asPublicKey(
        request(http())
          .put('/v1/wallet/addresses')
          .set('x-cosmos-app', APP_ID)
          .set('origin', 'https://phish.example')
          .send({
            account: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
            signedAt: new Date().toISOString(),
            signature: 'x',
            addresses: [
              {
                chain: 'solana',
                address: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV',
                signature: 'x',
              },
            ],
          }),
      ).expect(403);
      expect(res.body.code).toBe('wallet_app_origin_not_allowed');
    });

    it('issues identity tokens only to an app', async () => {
      const res = await asPublicKey(
        request(http()).post('/v1/wallet/auth/token').send({
          address: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
          signedAt: new Date().toISOString(),
          signature: 'x',
        }),
      ).expect(400);
      expect(res.body.code).toBe('wallet_app_unavailable');
    });
  });
});
