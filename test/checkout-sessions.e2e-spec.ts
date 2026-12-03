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
 * Checkout sessions: the wiring a unit test cannot see. The merchant routes
 * sit behind the gateway and the `payments:*` scopes and refuse the shared
 * public key; the page's read answers with no credential at all, never
 * cached, and shows the buyer's view only.
 */
const SECRET = 'topsecret-topsecret-topsecret-topsecret';
const ID = '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10';

const keyed =
  (username: string, role: string, permissions: string) => (r: request.Test) =>
    r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', username)
      .set('x-consumer-role', role)
      .set('x-consumer-env', 'dev')
      .set('x-consumer-permissions', permissions);

const asMerchant = keyed('cosmos_ana', 'user', 'payments:read,payments:write');
const asReader = keyed('cosmos_ana', 'user', 'payments:read');
const asPublicKey = keyed(
  'cosmos_public',
  'public',
  'payments:read,payments:write',
);

const BODY = {
  destination: 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO',
  amount: '25.5',
  reference: 'order_1234',
};

const ROW = {
  id: ID,
  consumerId: 'consumer_secret_id',
  network: 'testnet',
  status: 'open',
  amount: '25.5',
  chain: 'stellar',
  destination: BODY.destination,
  asset: 'native',
  assetIssuer: null,
  description: 'Orden 1234',
  reference: 'order_1234',
  successUrl: 'https://shop.example.com/paid',
  cancelUrl: null,
  localAmount: null,
  localCurrency: null,
  idempotencyKey: 'order_1234',
  requestHash: 'hash',
  paymentIntentId: 'cmh4x2k9a0001l70g8v5q3z2w',
  completedMethod: null,
  completedReference: null,
  completedAt: null,
  notifiedAt: null,
  expiresAt: new Date(Date.now() + 3_600_000),
  createdAt: new Date(),
  updatedAt: new Date(),
  methods: [],
};

describe('Checkout sessions (e2e)', () => {
  let app: INestApplication;
  const prismaMock: any = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    consumer: {
      upsert: jest.fn().mockResolvedValue({ id: 'consumer_secret_id' }),
    },
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    webhookEndpoint: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([{ count: 1 }]),
    checkoutSession: {
      findUnique: jest.fn(({ where }: any) =>
        Promise.resolve(where.id === ID ? { ...ROW } : null),
      ),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    paymentIntent: {
      findUnique: jest.fn().mockResolvedValue({ status: 'PENDING' }),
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
    prismaMock.checkoutSession.create.mockClear();
    prismaMock.checkoutSession.findUnique.mockClear();
  });

  const http = () => app.getHttpServer();

  it('refuses a caller without the gateway, the scope, or with the shared public key, before creating anything', async () => {
    const bare = await request(http())
      .post('/v1/checkout/sessions')
      .send(BODY)
      .expect(403);
    expect(bare.body.code).toBe('gateway_required');
    const scope = await asReader(
      request(http()).post('/v1/checkout/sessions').send(BODY),
    ).expect(403);
    expect(scope.body.code).toBe('insufficient_scope');
    await asPublicKey(
      request(http()).post('/v1/checkout/sessions').send(BODY),
    ).expect(403);
    await asPublicKey(
      request(http()).get(`/v1/checkout/sessions/${ID}`),
    ).expect(403);
    expect(prismaMock.checkoutSession.create).not.toHaveBeenCalled();
  });

  it('refuses an http return page and a description on two lines', async () => {
    for (const body of [
      { ...BODY, successUrl: 'http://shop.example.com/paid' },
      { ...BODY, cancelUrl: 'https://user:pass@shop.example.com/' },
      { ...BODY, description: 'line one\nline two' },
      { ...BODY, expiresInMinutes: 1 },
    ]) {
      const res = await asMerchant(
        request(http()).post('/v1/checkout/sessions').send(body),
      ).expect(400);
      expect(res.body.code).toBe('validation_failed');
    }
    expect(prismaMock.checkoutSession.create).not.toHaveBeenCalled();
  });

  it('serves the buyer’s page with no credential, never cached, without the merchant’s reference or wallet', async () => {
    const res = await request(http())
      .get(`/v1/payment-links/checkout-sessions/${ID}`)
      .expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      id: ID,
      status: 'open',
      amount: '25.5',
      description: 'Orden 1234',
      successUrl: 'https://shop.example.com/paid',
      methods: [
        {
          method: 'crypto',
          url: 'https://payments.cosmospay.lat/cmh4x2k9a0001l70g8v5q3z2w',
          paymentIntentId: 'cmh4x2k9a0001l70g8v5q3z2w',
        },
      ],
    });
    expect(JSON.stringify(res.body)).not.toMatch(
      /order_1234|consumer_secret_id|GCALNQQB|hash/,
    );
  });

  it('answers an id that is no uuid as missing without reading the table', async () => {
    await request(http())
      .get('/v1/payment-links/checkout-sessions/cmh4x2k9a0001l70g8v5q3z2w')
      .expect(404);
    await request(http())
      .get(
        '/v1/payment-links/checkout-sessions/5a1f0c9e-1b2d-4c3e-8f40-6a7b8c9d0e1f',
      )
      .expect(404);
    expect(prismaMock.checkoutSession.findUnique).toHaveBeenCalledTimes(1);
  });
});
