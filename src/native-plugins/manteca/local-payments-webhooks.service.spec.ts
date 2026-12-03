import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ApiErrorCode } from '@/common/errors/api-error';
import { LocalPaymentsWebhooks } from '@/native-plugins/manteca/local-payments-webhooks.service';
import { mantecaDb } from '@/native-plugins/manteca/manteca-memory-db.fake-spec';

const SANDBOX_SECRET = 'sandbox-webhook-secret-sandbox-webhook-secret';
const PRODUCTION_SECRET = 'production-webhook-secret-production-secret';

function signed(body: unknown, secret = SANDBOX_SECRET) {
  const raw = Buffer.from(JSON.stringify(body));
  return {
    rawBody: raw,
    signature: createHmac('sha256', secret).update(raw).digest('hex'),
  };
}

const onboardingUpdate = (status = 'ACTIVE') => ({
  event: 'USER_ONBOARDING_UPDATE',
  data: {
    user: {
      numberId: '10001',
      externalId: 'ver_1',
      email: 'ana@example.com',
      status,
      updatedAt: '2026-12-03T13:00:00.000Z',
      onboarding: {
        IDENTITY_VALIDATION: { required: true, status: 'COMPLETED' },
      },
    },
    updatedTasks: [],
  },
});

function setup() {
  const db = mantecaDb();
  const config = {
    get: jest.fn(() => ({
      environments: {
        public: {
          apiUrl: 'https://api.manteca.example',
          apiKey: 'p',
          webhookSecret: PRODUCTION_SECRET,
        },
        testnet: {
          apiUrl: 'https://sandbox.manteca.example',
          apiKey: 's',
          webhookSecret: SANDBOX_SECRET,
        },
      },
    })),
  };
  const verifications = {
    applyReported: jest.fn(() => Promise.resolve(true)),
  };
  const ramps = {
    applyReported: jest.fn(() => Promise.resolve(true)),
  };
  const qrPayments = {
    applyReported: jest.fn(() => Promise.resolve(true)),
    applyRefund: jest.fn(() => Promise.resolve(true)),
  };
  const accounts = {
    applyReported: jest.fn(() => Promise.resolve(true)),
    applyTransfer: jest.fn(() => Promise.resolve(true)),
    applyReversal: jest.fn(() => Promise.resolve(true)),
  };
  const webhooks = new LocalPaymentsWebhooks(
    config as never,
    db as never,
    verifications as never,
    ramps as never,
    qrPayments as never,
    accounts as never,
  );
  return { db, verifications, ramps, qrPayments, accounts, webhooks };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { code: string; getStatus(): number };
  }
  throw new Error('expected the call to fail');
}

describe('LocalPaymentsWebhooks', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('applies a user event to the network whose secret signed it, once per body', async () => {
    const { db, verifications, webhooks } = setup();
    const delivery = signed(onboardingUpdate());

    await expect(webhooks.receive(delivery)).resolves.toEqual({
      received: true,
    });
    await webhooks.receive(delivery);

    expect(verifications.applyReported).toHaveBeenCalledTimes(1);
    expect(verifications.applyReported).toHaveBeenCalledWith('testnet', {
      numberId: '10001',
      externalId: 'ver_1',
      status: 'active',
      tasks: { IDENTITY_VALIDATION: { required: true, status: 'completed' } },
      updatedAt: new Date('2026-12-03T13:00:00.000Z'),
    });
    expect(db.localPaymentsWebhookEvent.rows).toHaveLength(1);
    expect(db.localPaymentsWebhookEvent.rows[0]).toMatchObject({
      network: 'testnet',
      event: 'USER_ONBOARDING_UPDATE',
      processedAt: expect.any(Date),
    });
    expect(JSON.stringify(db.localPaymentsWebhookEvent.rows)).not.toContain(
      'ana@example.com',
    );
  });

  it('accepts the key-sorted signature the provider’s sample computes', async () => {
    const { verifications, webhooks } = setup();
    const body = onboardingUpdate();
    const raw = Buffer.from(JSON.stringify(body));
    const sortedSignature = createHmac('sha256', PRODUCTION_SECRET)
      .update(
        '{"data":{"updatedTasks":[],"user":{"email":"ana@example.com","externalId":"ver_1","numberId":"10001","onboarding":{"IDENTITY_VALIDATION":{"required":true,"status":"COMPLETED"}},"status":"ACTIVE","updatedAt":"2026-12-03T13:00:00.000Z"}},"event":"USER_ONBOARDING_UPDATE"}',
      )
      .digest('hex');

    await webhooks.receive({ rawBody: raw, signature: sortedSignature });

    expect(verifications.applyReported).toHaveBeenCalledWith(
      'public',
      expect.anything(),
    );
  });

  it('applies again a delivery recorded but never applied', async () => {
    const { db, verifications, webhooks } = setup();
    const delivery = signed(onboardingUpdate());
    verifications.applyReported.mockRejectedValueOnce(new Error('db down'));

    await expect(webhooks.receive(delivery)).rejects.toThrow('db down');
    expect(db.localPaymentsWebhookEvent.rows[0].processedAt).toBeNull();

    await webhooks.receive(delivery);
    expect(verifications.applyReported).toHaveBeenCalledTimes(2);
    expect(db.localPaymentsWebhookEvent.rows[0].processedAt).toBeInstanceOf(
      Date,
    );
  });

  it('refuses a forgery, an unsigned and an empty delivery with 401, writing nothing', async () => {
    const { db, verifications, webhooks } = setup();
    const forged = signed(onboardingUpdate(), 'x'.repeat(48));

    for (const delivery of [
      forged,
      { rawBody: forged.rawBody, signature: undefined },
      { rawBody: Buffer.alloc(0), signature: forged.signature },
      { rawBody: undefined, signature: forged.signature },
    ]) {
      const error = await failure(webhooks.receive(delivery));
      expect(error.code).toBe(ApiErrorCode.WebhookSignatureInvalid);
      expect(error.getStatus()).toBe(401);
    }
    expect(db.localPaymentsWebhookEvent.rows).toEqual([]);
    expect(verifications.applyReported).not.toHaveBeenCalled();
  });

  it('records and acknowledges an event this release does not act on', async () => {
    const { db, verifications, ramps, webhooks } = setup();

    await webhooks.receive(
      signed({ event: 'CRYPTO_WITHDRAWAL_STATUS_UPDATE', data: { id: 'w_1' } }),
    );

    expect(verifications.applyReported).not.toHaveBeenCalled();
    expect(ramps.applyReported).not.toHaveBeenCalled();
    expect(db.localPaymentsWebhookEvent.rows).toEqual([
      expect.objectContaining({
        event: 'CRYPTO_WITHDRAWAL_STATUS_UPDATE',
        processedAt: null,
      }),
    ]);
  });

  it('applies a synthetic’s progress to the ramp of the network that signed it', async () => {
    const { db, ramps, webhooks } = setup();

    await webhooks.receive(
      signed({
        event: 'SYNTHETIC_STATUS_UPDATE',
        data: {
          id: 'syn_1',
          externalId: 'ramp_1',
          status: 'COMPLETED',
          type: 'RAMP_OPERATION',
          details: { assetAmount: '12.34', againstAmount: '15000' },
          updatedAt: '2026-12-03T13:00:00.000Z',
        },
      }),
    );

    expect(ramps.applyReported).toHaveBeenCalledWith(
      'testnet',
      expect.objectContaining({
        id: 'syn_1',
        externalId: 'ramp_1',
        status: 'COMPLETED',
        assetAmount: '12.34',
      }),
    );
    expect(db.localPaymentsWebhookEvent.rows[0].processedAt).toBeInstanceOf(
      Date,
    );
  });

  it('hands a synthetic that is no ramp to the QR payments, and a refund to them', async () => {
    const { ramps, qrPayments, webhooks } = setup();
    ramps.applyReported.mockResolvedValueOnce(false);

    await webhooks.receive(
      signed({
        event: 'SYNTHETIC_STATUS_UPDATE',
        data: { id: 'syn_qr', externalId: 'qr_1', status: 'COMPLETED' },
      }),
    );
    await webhooks.receive(
      signed({
        event: 'PAYMENT_REFUND',
        data: { syntheticId: 'syn_qr', amount: '2.5' },
      }),
    );

    expect(qrPayments.applyReported).toHaveBeenCalledWith(
      'testnet',
      expect.objectContaining({ id: 'syn_qr' }),
    );
    expect(qrPayments.applyRefund).toHaveBeenCalledWith('testnet', {
      syntheticId: 'syn_qr',
      amount: '2.5',
    });
  });

  it('acknowledges a signed body it cannot read, recording nothing', async () => {
    const { db, webhooks } = setup();
    const raw = Buffer.from('not json');
    const signature = createHmac('sha256', SANDBOX_SECRET)
      .update(raw)
      .digest('hex');

    await expect(
      webhooks.receive({ rawBody: raw, signature }),
    ).resolves.toEqual({ received: true });
    await webhooks.receive(signed({ data: {} }));
    expect(db.localPaymentsWebhookEvent.rows).toEqual([]);
  });

  it('acknowledges a user event that names no user', async () => {
    const { verifications, webhooks } = setup();
    await webhooks.receive(
      signed({ event: 'USER_STATUS_UPDATE', data: { status: 'ACTIVE' } }),
    );
    expect(verifications.applyReported).not.toHaveBeenCalled();
  });

  it('hands the local accounts’ events to the accounts, each to its own rule', async () => {
    const { accounts, webhooks } = setup();
    const account = {
      address: '0000003100098765432100',
      status: 'ACTIVE',
      externalId: 'acc_1',
    };
    const transfer = {
      id: 't1',
      type: 'DEPOSIT',
      to: '0000003100098765432100',
      amount: '50000.00',
      status: 'COMPLETED',
    };
    const reversal = {
      transferId: 't1',
      reversalId: 'r1',
      filledAmount: '0',
      partial: false,
    };

    await webhooks.receive(
      signed({ event: 'VIRTUAL_ACCOUNT_STATUS_UPDATE', data: account }),
    );
    await webhooks.receive(
      signed({ event: 'VIRTUAL_ACCOUNT_TRANSFER_STATUS', data: transfer }),
    );
    accounts.applyReversal.mockResolvedValueOnce(false);
    await expect(
      webhooks.receive(
        signed({ event: 'VIRTUAL_ACCOUNT_TRANSFER_REVERTED', data: reversal }),
      ),
    ).resolves.toEqual({ received: true });

    expect(accounts.applyReported).toHaveBeenCalledWith('testnet', account);
    expect(accounts.applyTransfer).toHaveBeenCalledWith('testnet', transfer);
    expect(accounts.applyReversal).toHaveBeenCalledWith('testnet', reversal);
  });
});
