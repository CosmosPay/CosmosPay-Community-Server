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
 * The local wallet method (native plugin `mercadopago`): the wiring a unit
 * test cannot see. The merchant's connection routes sit behind the gateway
 * and the `payments:*` scopes and refuse the shared public key; the OAuth
 * callback and the notifications are served with no credential, refuse what
 * they must before anything reaches the partner, and say nothing about which
 * sessions exist.
 */
const SECRET = 'topsecret-topsecret-topsecret-topsecret';
const SESSION = '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10';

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

describe('Local wallet checkout (e2e)', () => {
  let app: INestApplication;
  const fetchSpy = jest.spyOn(globalThis, 'fetch');
  const prismaMock: any = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    consumer: {
      upsert: jest.fn().mockResolvedValue({ id: 'consumer_ana' }),
    },
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    webhookEndpoint: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([{ count: 1 }]),
    mercadoPagoOAuthState: {
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    mercadoPagoConnection: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    mercadoPagoCheckout: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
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
    fetchSpy.mockRestore();
    await app.close();
  });

  beforeEach(() => {
    prismaMock.mercadoPagoOAuthState.create.mockClear();
    prismaMock.mercadoPagoCheckout.findUnique.mockClear();
    fetchSpy.mockClear();
  });

  const http = () => app.getHttpServer();
  const CONNECT = { returnUrl: 'https://shop.example.com/settings' };

  it('refuses a caller without the gateway, the scope, or with the shared public key', async () => {
    const bare = await request(http())
      .post('/v1/checkout/local-wallet/connect')
      .send(CONNECT)
      .expect(403);
    expect(bare.body.code).toBe('gateway_required');
    const scope = await asReader(
      request(http()).post('/v1/checkout/local-wallet/connect').send(CONNECT),
    ).expect(403);
    expect(scope.body.code).toBe('insufficient_scope');
    await asReader(request(http()).delete('/v1/checkout/local-wallet')).expect(
      403,
    );
    for (const call of [
      request(http()).post('/v1/checkout/local-wallet/connect').send(CONNECT),
      request(http()).get('/v1/checkout/local-wallet'),
      request(http()).delete('/v1/checkout/local-wallet'),
    ]) {
      await asPublicKey(call).expect(403);
    }
    expect(prismaMock.mercadoPagoOAuthState.create).not.toHaveBeenCalled();
  });

  it('answers the partner’s authorization page for an https return page only', async () => {
    const bad = await asMerchant(
      request(http())
        .post('/v1/checkout/local-wallet/connect')
        .send({ returnUrl: 'http://shop.example.com/settings' }),
    ).expect(400);
    expect(bad.body.code).toBe('validation_failed');

    const res = await asMerchant(
      request(http()).post('/v1/checkout/local-wallet/connect').send(CONNECT),
    ).expect(201);
    const url = new URL(res.body.authorizationUrl);
    expect(url.origin).toBe('https://auth.mercadopago.example');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.cosmospay.example/v1/payment-links/local-wallet/callback',
    );
    expect(prismaMock.mercadoPagoOAuthState.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: url.searchParams.get('state'),
        consumerId: 'consumer_ana',
        network: 'testnet',
        returnUrl: CONNECT.returnUrl,
      }),
    });
    const status = await asMerchant(
      request(http()).get('/v1/checkout/local-wallet'),
    ).expect(200);
    expect(status.body.connected).toBe(false);
  });

  it('serves the OAuth callback with no credential, refusing an unknown state before calling the partner', async () => {
    const res = await request(http())
      .get('/v1/payment-links/local-wallet/callback?state=forged&code=TG-1')
      .expect(400);
    expect(res.body.code).toBe('validation_failed');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('takes notifications with no credential: a bad id is a 404, a forged signature a 401, anything else the same 200', async () => {
    await request(http())
      .post(
        '/v1/payment-links/checkout-sessions/not-a-uuid/local-wallet/notifications',
      )
      .send({ type: 'payment', data: { id: '1' } })
      .expect(404);
    const forged = await request(http())
      .post(
        `/v1/payment-links/checkout-sessions/${SESSION}/local-wallet/notifications?data.id=1&type=payment`,
      )
      .set(
        'x-signature',
        `ts=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
      )
      .set('x-request-id', 'req-1')
      .send({ type: 'payment', data: { id: '1' } })
      .expect(401);
    expect(forged.body.code).toBe('webhook_signature_invalid');
    const hint = await request(http())
      .post(
        `/v1/payment-links/checkout-sessions/${SESSION}/local-wallet/notifications?data.id=1&type=payment`,
      )
      .send({ type: 'payment', data: { id: '1' } })
      .expect(200);
    expect(hint.body).toEqual({ received: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
