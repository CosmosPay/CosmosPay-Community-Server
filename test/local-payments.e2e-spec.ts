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
const asPayer = keyed('cosmos_ana', 'user', 'offramp:read,offramp:write');
const asPublicKey = keyed('cosmos_public', 'public', SCOPES);

const SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

const PURCHASE = {
  side: 'buy',
  asset: 'USDC',
  currency: 'ARS',
  amount: '15000',
  amountUnit: 'fiat',
  network: 'SOLANA',
  address: SOLANA,
};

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
        if (method === 'GET' && path === '/crypto/v2/prices/direct/USDC_ARS') {
          return new Response(
            JSON.stringify({
              ticker: 'USDC_ARS',
              buy: '1200',
              sell: '1150',
              effectivePrice: { buy: '1215.5', sell: '1140' },
            }),
            { status: 200 },
          );
        }
        if (
          method === 'POST' &&
          path === '/wallet/v1/user-actions/assign-virtual-account'
        ) {
          const account = body as { asset: string; externalId: string };
          return new Response(
            JSON.stringify({
              id: 'va_e2e',
              address: '0000003100098765432100',
              alias: 'ANA.COSMOS.ARS',
              legalId: '20123456789',
              status: 'PENDING',
              bank: 'BANK_TRANSFER',
              currency: account.asset,
              externalId: account.externalId,
            }),
            { status: 200 },
          );
        }
        if (method === 'POST' && path === '/crypto/v2/payment-locks') {
          const destination = (body as { paymentDestination: string })
            .paymentDestination;
          const open =
            destination === 'qr3manualamount' &&
            !(body as { amount?: string }).amount;
          return new Response(
            JSON.stringify({
              code: open ? '' : 'lock-e2e',
              type: 'QR3',
              paymentRecipientName: 'Comercio SRL',
              paymentRecipientLegalId: '30712345678',
              paymentAssetAmount: open ? '0' : '15000',
              paymentAsset: 'ARS',
              paymentPrice: '1250',
              paymentAgainstAmount: open ? '0' : '12',
              paymentAgainst: 'USDT',
              expireAt: new Date(Date.now() + 240_000).toISOString(),
            }),
            { status: open ? 206 : 201 },
          );
        }
        if (method === 'POST' && path === '/crypto/v2/synthetics/qr-payment') {
          const payment = body as { externalId: string };
          return new Response(
            JSON.stringify({
              id: 'syn_qr_e2e',
              externalId: payment.externalId,
              type: 'QR_PAYMENT',
              status: 'ACTIVE',
              currentStage: 1,
              stages: {
                '1': { stageType: 'ORDER' },
                '2': { stageType: 'WITHDRAW' },
              },
              updatedAt: '2026-12-03T15:00:00.000Z',
            }),
            { status: 201 },
          );
        }
        if (method === 'POST' && path === '/crypto/v2/synthetics/ramp-on') {
          const ramp = body as { externalId: string };
          return new Response(
            JSON.stringify({
              id: 'syn_1',
              numberId: '5001',
              externalId: ramp.externalId,
              type: 'RAMP_OPERATION',
              status: 'ACTIVE',
              currentStage: 1,
              details: {
                assetAmount: '12.3406',
                againstAmount: '15000',
                price: '1215.5',
                depositAddress: '0000003100099999999999',
              },
              stages: {
                '1': { stageType: 'DEPOSIT' },
                '2': { stageType: 'ORDER' },
                '3': { stageType: 'WITHDRAW' },
              },
              updatedAt: '2026-12-03T15:00:00.000Z',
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

  it('refuses a purchase before the verification is active', async () => {
    const res = await asAna(
      request(http()).post('/v1/local-payments/ramps').send(PURCHASE),
    ).expect(409);
    expect(res.body.code).toBe('verification_required');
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

  it('prices, opens, lists and reads a purchase once the verification is active (after the webhook above)', async () => {
    const quote = await asAna(
      request(http()).get('/v1/local-payments/ramps/quote').query({
        side: 'buy',
        asset: 'usdc',
        currency: 'ars',
        amount: '15000',
      }),
    ).expect(200);
    expect(quote.body).toMatchObject({
      price: '1215.5',
      fiatAmount: '15000',
      tokenAmount: '12.3406',
    });

    await asAna(
      request(http())
        .post('/v1/local-payments/ramps')
        .send({
          ...PURCHASE,
          address: '0x52908400098527886E0F7030069857D2E4169EE7',
        }),
    ).expect(400);

    const opened = await asAna(
      request(http())
        .post('/v1/local-payments/ramps')
        .set('idempotency-key', 'e2e-buy-1')
        .send(PURCHASE),
    ).expect(201);
    expect(opened.body).toMatchObject({
      side: 'buy',
      status: 'awaiting_deposit',
      network: 'SOLANA',
      address: SOLANA,
      deposit: {
        kind: 'fiat',
        asset: 'ARS',
        amount: '15000',
        address: '0000003100099999999999',
      },
    });
    expect(sent.at(-1)).toMatchObject({
      method: 'POST',
      path: '/crypto/v2/synthetics/ramp-on',
      body: {
        userAnyId: '10001',
        externalId: opened.body.id,
        againstAmount: '15000',
        destination: { address: SOLANA, network: 'SOLANA' },
      },
    });

    const replay = await asAna(
      request(http())
        .post('/v1/local-payments/ramps')
        .set('idempotency-key', 'e2e-buy-1')
        .send(PURCHASE),
    ).expect(201);
    expect(replay.body.id).toBe(opened.body.id);
    const conflict = await asAna(
      request(http())
        .post('/v1/local-payments/ramps')
        .set('idempotency-key', 'e2e-buy-1')
        .send({ ...PURCHASE, amount: '20000' }),
    ).expect(409);
    expect(conflict.body.code).toBe('idempotency_conflict');

    const listed = await asAna(
      request(http()).get('/v1/local-payments/ramps'),
    ).expect(200);
    expect(listed.body).toMatchObject({ total: 1, take: 20, skip: 0 });

    await asAna(
      request(http()).get(`/v1/local-payments/ramps/${opened.body.id}`),
    ).expect(200);
    await asAnaProduction(
      request(http()).get(`/v1/local-payments/ramps/${opened.body.id}`),
    ).expect(404);
    for (const call of [
      () => request(http()).get('/v1/local-payments/ramps'),
      () => request(http()).get(`/v1/local-payments/ramps/${opened.body.id}`),
    ]) {
      const res = await asPublicKey(call()).expect(403);
      expect(res.body.code).toBe('account_required');
    }

    const completed = delivery({
      event: 'SYNTHETIC_STATUS_UPDATE',
      data: {
        id: 'syn_1',
        externalId: opened.body.id,
        status: 'COMPLETED',
        type: 'RAMP_OPERATION',
        updatedAt: '2026-12-03T16:00:00.000Z',
      },
    });
    await request(http())
      .post('/v1/local-payments/webhooks')
      .set('content-type', 'application/json')
      .set('md-webhook-signature', completed.signature)
      .send(completed.raw)
      .expect(200);
    const done = await asAna(
      request(http()).get(`/v1/local-payments/ramps/${opened.body.id}`),
    ).expect(200);
    expect(done.body).toMatchObject({ status: 'completed', deposit: null });
  });

  it('previews and pays a merchant’s QR, and applies its refund (after the webhook above)', async () => {
    const scope = await asAna(
      request(http())
        .post('/v1/local-payments/qr-payments/preview')
        .send({ destination: 'qr3', asset: 'USDT', network: 'SOLANA' }),
    ).expect(403);
    expect(scope.body.code).toBe('insufficient_scope');

    const open = await asPayer(
      request(http()).post('/v1/local-payments/qr-payments/preview').send({
        destination: 'qr3manualamount',
        asset: 'USDT',
        network: 'SOLANA',
      }),
    ).expect(422);
    expect(open.body.code).toBe('amount_required');

    const preview = await asPayer(
      request(http())
        .post('/v1/local-payments/qr-payments/preview')
        .send({ destination: 'qr3', asset: 'usdt', network: 'solana' }),
    ).expect(201);
    expect(preview.body).toMatchObject({
      status: 'previewed',
      rail: 'QR3',
      recipient: { name: 'Comercio SRL', taxIdHint: '678' },
      localCurrency: 'ARS',
      localAmount: '15000',
      asset: 'USDT',
      assetAmount: '12',
    });
    expect(JSON.stringify(preview.body)).not.toContain('lock-e2e');

    const paid = await asPayer(
      request(http()).post(
        `/v1/local-payments/qr-payments/${preview.body.id}/pay`,
      ),
    ).expect(200);
    expect(paid.body.status).toBe('processing');
    expect(sent.at(-1)).toMatchObject({
      path: '/crypto/v2/synthetics/qr-payment',
      body: { qrCode: 'lock-e2e', externalId: preview.body.id },
    });
    await asPayer(
      request(http()).post(
        `/v1/local-payments/qr-payments/${preview.body.id}/pay`,
      ),
    ).expect(200);
    expect(
      sent.filter((call) => call.path === '/crypto/v2/synthetics/qr-payment'),
    ).toHaveLength(1);

    const payerProduction = keyed(
      'cosmos_ana',
      'user',
      'offramp:read,offramp:write',
      'prod',
    );
    await payerProduction(
      request(http()).get(`/v1/local-payments/qr-payments/${preview.body.id}`),
    ).expect(404);

    const refund = delivery({
      event: 'PAYMENT_REFUND',
      data: { syntheticId: 'syn_qr_e2e', amount: '12' },
    });
    await request(http())
      .post('/v1/local-payments/webhooks')
      .set('content-type', 'application/json')
      .set('md-webhook-signature', refund.signature)
      .send(refund.raw)
      .expect(200);
    const listed = await asPayer(
      request(http()).get('/v1/local-payments/qr-payments'),
    ).expect(200);
    expect(listed.body.total).toBe(1);
    expect(listed.body.data[0]).toMatchObject({
      id: preview.body.id,
      refundedAmount: '12',
    });
  });

  it('opens a local account, activates it and lists the money paid into it, from the webhook', async () => {
    const scope = await asPayer(
      request(http())
        .post('/v1/local-payments/accounts')
        .send({ currency: 'ARS' }),
    ).expect(403);
    expect(scope.body.code).toBe('insufficient_scope');
    await asPublicKey(
      request(http())
        .post('/v1/local-payments/accounts')
        .send({ currency: 'ARS' }),
    ).expect(403);
    await asAna(
      request(http())
        .post('/v1/local-payments/accounts')
        .send({ currency: 'CLP' }),
    ).expect(400);

    const opened = await asAna(
      request(http())
        .post('/v1/local-payments/accounts')
        .send({ currency: 'ars' }),
    ).expect(201);
    expect(opened.body).toMatchObject({
      currency: 'ARS',
      status: 'pending',
      details: null,
    });
    expect(JSON.stringify(opened.body)).not.toContain('20123456789');
    expect(sent.at(-1)).toMatchObject({
      path: '/wallet/v1/user-actions/assign-virtual-account',
      body: { asset: 'ARS', externalId: opened.body.id },
    });

    const active = delivery({
      event: 'VIRTUAL_ACCOUNT_STATUS_UPDATE',
      data: {
        address: '0000003100098765432100',
        alias: 'ANA.COSMOS.ARS',
        legalId: '20123456789',
        platform: 'WALLET',
        status: 'ACTIVE',
        externalId: opened.body.id,
      },
    });
    await request(http())
      .post('/v1/local-payments/webhooks')
      .set('content-type', 'application/json')
      .set('md-webhook-signature', active.signature)
      .send(active.raw)
      .expect(200);
    const view = await asReader(
      request(http()).get(`/v1/local-payments/accounts/${opened.body.id}`),
    ).expect(200);
    expect(view.body).toMatchObject({
      status: 'active',
      details: { address: '0000003100098765432100', alias: 'ANA.COSMOS.ARS' },
    });

    const deposit = delivery({
      event: 'VIRTUAL_ACCOUNT_TRANSFER_STATUS',
      data: {
        id: 'dep_e2e',
        type: 'DEPOSIT',
        from: '0140000003000012345678',
        fromName: 'Juan Pérez',
        fromLegalId: '20-87654321-0',
        to: '0000003100098765432100',
        currency: 'ARS',
        amount: '50000.00',
        status: 'COMPLETED',
        creationTime: '2026-12-03T15:10:00.000Z',
        updatedAt: '2026-12-03T15:10:05.000Z',
      },
    });
    await request(http())
      .post('/v1/local-payments/webhooks')
      .set('content-type', 'application/json')
      .set('md-webhook-signature', deposit.signature)
      .send(deposit.raw)
      .expect(200);
    const transfers = await asReader(
      request(http()).get(
        `/v1/local-payments/accounts/${opened.body.id}/transfers`,
      ),
    ).expect(200);
    expect(transfers.body.total).toBe(1);
    expect(transfers.body.data[0]).toMatchObject({
      direction: 'deposit',
      status: 'completed',
      amount: '50000',
      counterpartyHint: '5678',
    });
    expect(JSON.stringify(transfers.body)).not.toMatch(/Juan|20-87654321-0/);

    await asAnaProduction(
      request(http()).get(`/v1/local-payments/accounts/${opened.body.id}`),
    ).expect(404);
    const listed = await asReader(
      request(http()).get('/v1/local-payments/accounts'),
    ).expect(200);
    expect(listed.body.data.map((a: { id: string }) => a.id)).toEqual([
      opened.body.id,
    ]);
  });
});
