import { createHmac } from 'node:crypto';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { mantecaDb } from '@/native-plugins/manteca/manteca-memory-db.fake-spec';
import { PrismaService } from '@/prisma/prisma.service';

const SECRET = 'topsecret-topsecret-topsecret-topsecret';
const WEBHOOK_SECRET = 'e2e-manteca-webhook-secret-e2e-manteca-webhook-secret';
const SANDBOX = 'https://sandbox.manteca.example';

const keyed =
  (username: string, role: string, permissions: string, env = 'dev') =>
  (r: request.Test) =>
    r
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', username)
      .set('x-consumer-role', role)
      .set('x-consumer-env', env)
      .set('x-consumer-permissions', permissions);

const SCOPES = 'onramp:read,onramp:write';
const asAna = keyed('cosmos_ana', 'user', SCOPES);
const asAnaProduction = keyed('cosmos_ana', 'user', SCOPES, 'prod');
const asReader = keyed('cosmos_ana', 'user', 'onramp:read');
const asPublicKey = keyed('cosmos_public', 'public', SCOPES);

const PERSON = {
  country: 'AR',
  taxId: '20-12345678-6',
  email: 'ana@example.com',
};

/** A delivery of the partner's webhook, signed with the sandbox's secret (or another). */
function delivery(body: unknown, secret = WEBHOOK_SECRET) {
  const raw = JSON.stringify(body);
  return {
    raw,
    signature: createHmac('sha256', secret).update(raw).digest('hex'),
  };
}

/**
 * The wiring of local payments (plugin `manteca`): the verification routes,
 * the guards in front of them, and the partner's signed webhook, end to end
 * against the sandbox environment the suite pins, with the partner's HTTP
 * answered here.
 */
describe('Local payments (e2e)', () => {
  let app: INestApplication;
  let fetchSpy: jest.SpyInstance;
  const db = mantecaDb();
  const sent: { method: string; path: string; key?: string; body?: unknown }[] =
    [];
  const prisma = {
    ...db,
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    $queryRaw: jest.fn().mockResolvedValue([{ count: 1 }]),
    consumer: {
      upsert: jest.fn(({ where }: { where: { apisixUsername: string } }) =>
        Promise.resolve({ id: `c_${where.apisixUsername}` }),
      ),
    },
  };

  beforeAll(async () => {
    const realFetch = global.fetch;
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.startsWith(`${SANDBOX}/`)) return realFetch(input, init);
        const method = init?.method ?? 'GET';
        const path = new URL(url).pathname;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const body =
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        sent.push({ method, path, key: headers['md-api-key'], body });
        if (
          method === 'POST' &&
          path === '/crypto/v2/onboarding-actions/initial'
        ) {
          return new Response(
            JSON.stringify({
              user: {
                numberId: '10001',
                externalId: (body as { externalId: string }).externalId,
                status: 'ONBOARDING',
                updatedAt: '2026-12-03T12:00:00.000Z',
                onboarding: {
                  EMAIL_VALIDATION: { required: true, status: 'COMPLETED' },
                  IDENTITY_VALIDATION: { required: true, status: 'PENDING' },
                },
              },
              person: { legalId: '20123456786' },
              causedConflict: false,
            }),
            { status: 201 },
          );
        }
        if (
          method === 'POST' &&
          path === '/crypto/v2/onboarding-actions/upload-identity-image'
        ) {
          return new Response(
            JSON.stringify({ url: 'https://storage.example/upload?sig=1' }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ internalStatus: 'NOT_FOUND' }), {
          status: 404,
        });
      });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    fetchSpy.mockRestore();
    await app.close();
  });

  const http = () => app.getHttpServer();

  it('refuses a caller without the gateway, a key without the scope, and the shared public key', async () => {
    await request(http()).get('/v1/local-payments/verification').expect(403);
    const scope = await asReader(
      request(http()).post('/v1/local-payments/verification').send(PERSON),
    ).expect(403);
    expect(scope.body.code).toBe('insufficient_scope');
    for (const call of [
      () => request(http()).get('/v1/local-payments/verification'),
      () =>
        request(http()).post('/v1/local-payments/verification').send(PERSON),
      () =>
        request(http())
          .post('/v1/local-payments/verification/documents')
          .send({ side: 'FRONT', fileName: 'dni.jpg' }),
    ]) {
      const res = await asPublicKey(call()).expect(403);
      expect(res.body.code).toBe('account_required');
    }
    expect(sent).toEqual([]);
  });

  it('answers misconfigured on a network the deployment does not serve, naming no setting', async () => {
    const res = await asAnaProduction(
      request(http()).post('/v1/local-payments/verification').send(PERSON),
    ).expect(503);
    expect(res.body.code).toBe('misconfigured');
    expect(JSON.stringify(res.body)).not.toMatch(/MANTECA|Manteca|manteca/);
  });

  it('validates the request before anything reaches the partner', async () => {
    for (const body of [
      { ...PERSON, country: 'US' },
      { ...PERSON, taxId: 'abc' },
      { ...PERSON, email: 'not-an-email' },
      { ...PERSON, extra: true },
    ]) {
      await asAna(
        request(http()).post('/v1/local-payments/verification').send(body),
      ).expect(400);
    }
    await asAna(
      request(http())
        .post('/v1/local-payments/verification/documents')
        .send({ side: 'FRONT', fileName: 'dni.exe' }),
    ).expect(400);
    expect(sent).toEqual([]);
  });

  it('needs a verification before an upload, starts one, refuses a second and hands out upload links', async () => {
    const early = await asAna(
      request(http())
        .post('/v1/local-payments/verification/documents')
        .send({ side: 'FRONT', fileName: 'dni.jpg' }),
    ).expect(409);
    expect(early.body.code).toBe('verification_required');

    const none = await asAna(
      request(http()).get('/v1/local-payments/verification'),
    ).expect(200);
    expect(none.body).toMatchObject({ status: 'none', tasks: [] });

    const started = await asAna(
      request(http()).post('/v1/local-payments/verification').send(PERSON),
    ).expect(201);
    expect(started.body).toEqual({
      status: 'onboarding',
      country: 'AR',
      taxIdHint: '786',
      tasks: [
        { task: 'email_validation', required: true, status: 'completed' },
        { task: 'identity_document', required: true, status: 'pending' },
      ],
      pendingTasks: ['identity_document'],
      updatedAt: expect.any(String),
    });
    expect(sent.at(-1)).toMatchObject({
      method: 'POST',
      path: '/crypto/v2/onboarding-actions/initial',
      key: 'e2e-manteca-sandbox-key',
      body: {
        email: 'ana@example.com',
        legalId: '20-12345678-6',
        exchange: 'ARGENTINA',
        type: 'INDIVIDUAL',
      },
    });
    expect(JSON.stringify(db.localPaymentsVerification.rows)).not.toMatch(
      /12345678|ana@example/,
    );

    const again = await asAna(
      request(http()).post('/v1/local-payments/verification').send(PERSON),
    ).expect(409);
    expect(again.body.code).toBe('verification_exists');

    const upload = await asAna(
      request(http())
        .post('/v1/local-payments/verification/documents')
        .send({ side: 'front', fileName: 'dni-front.jpg' }),
    ).expect(200);
    expect(upload.body).toEqual({
      side: 'FRONT',
      method: 'PUT',
      uploadUrl: 'https://storage.example/upload?sig=1',
      expiresInSeconds: 90,
    });
  });

  it('applies the partner’s signed webhook, once, and refuses a forged one', async () => {
    const body = {
      event: 'USER_ONBOARDING_UPDATE',
      data: {
        user: {
          numberId: '10001',
          status: 'ACTIVE',
          updatedAt: '2026-12-03T13:00:00.000Z',
          onboarding: {
            EMAIL_VALIDATION: { required: true, status: 'COMPLETED' },
            IDENTITY_VALIDATION: { required: true, status: 'COMPLETED' },
          },
        },
        updatedTasks: [],
      },
    };
    const forged = delivery(body, 'x'.repeat(48));
    await request(http())
      .post('/v1/local-payments/webhooks')
      .set('content-type', 'application/json')
      .set('md-webhook-signature', forged.signature)
      .send(forged.raw)
      .expect(401);

    const signed = delivery(body);
    for (let i = 0; i < 2; i++) {
      const res = await request(http())
        .post('/v1/local-payments/webhooks')
        .set('content-type', 'application/json')
        .set('md-webhook-signature', signed.signature)
        .send(signed.raw)
        .expect(200);
      expect(res.body).toEqual({ received: true });
    }
    expect(db.localPaymentsWebhookEvent.rows).toHaveLength(1);

    const view = await asAna(
      request(http()).get('/v1/local-payments/verification'),
    ).expect(200);
    expect(view.body).toMatchObject({ status: 'active', pendingTasks: [] });
  });
});
