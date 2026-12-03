import { Logger } from '@nestjs/common';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { PublicRecordTokens } from '@/common/public-record-token';
import { UpstreamStatusError } from '@/common/upstream-http';
import {
  LocalQrPaymentsService,
  type PreviewQrInput,
} from '@/native-plugins/manteca/local-qr-payments.service';
import { readSynthetic } from '@/native-plugins/manteca/local-ramp';
import { mantecaDb } from '@/native-plugins/manteca/manteca-memory-db.fake-spec';

const key = (
  username: string,
  environment: 'prod' | 'dev' = 'dev',
  role: GatewayConsumer['role'] = 'user',
): GatewayConsumer => ({
  username,
  credentialId: null,
  environment,
  role,
  permissions: ['offramp:read', 'offramp:write'],
  organizationId: null,
  plan: null,
  planSwapFeeBps: null,
});
const ana = key('cosmos_ana');
const bruno = key('cosmos_bruno');
const anaProduction = key('cosmos_ana', 'prod');
const publicKey = key('cosmos_public', 'dev', 'public');

const QR = 'qr3';
const INPUT: PreviewQrInput = {
  destination: QR,
  asset: 'USDT',
  network: 'SOLANA',
};

const lock = (over: Record<string, unknown> = {}) => ({
  code: 'lock-1',
  type: 'QR3',
  paymentRecipientName: 'Comercio SRL',
  paymentRecipientLegalId: '30712345678',
  paymentAssetAmount: '15000',
  paymentAsset: 'ARS',
  paymentPrice: '1250',
  paymentAgainstAmount: '12',
  paymentAgainst: 'USDT',
  expireAt: new Date(Date.now() + 4 * 60 * 1000).toISOString(),
  ...over,
});

const synthetic = (externalId: string, over: Record<string, unknown> = {}) => ({
  id: `syn_${externalId}`,
  externalId,
  type: 'QR_PAYMENT',
  status: 'ACTIVE',
  currentStage: 1,
  details: {},
  stages: { '1': { stageType: 'ORDER' }, '2': { stageType: 'WITHDRAW' } },
  updatedAt: '2026-12-03T15:00:00.000Z',
  ...over,
});

const refusal = (status: number, word: string) =>
  new UpstreamStatusError(
    'Manteca',
    status,
    null,
    ['internalStatus'],
    `{"internalStatus":"${word}"}`,
  );

function setup() {
  const db = mantecaDb();
  const config = {
    get: jest.fn((path: string) => {
      if (path === 'apisix') return { publicConsumer: 'cosmos_public' };
      if (path === 'stellar') return { network: 'testnet' };
      throw new Error(`no config ${path}`);
    }),
  };
  const consumers = {
    resolveId: jest.fn((c: GatewayConsumer) =>
      Promise.resolve(`c_${c.username}`),
    ),
  };
  const verifications = {
    operatingUser: jest.fn(() => Promise.resolve('10001')),
    userNumber: jest.fn((): Promise<string | null> => Promise.resolve('10001')),
  };
  const client = {
    isConfigured: jest.fn(() => true),
    paymentLock: jest.fn((): Promise<Record<string, unknown>> =>
      Promise.resolve(lock()),
    ),
    qrPayment: jest.fn((_network: string, body: { externalId: string }) =>
      Promise.resolve<Record<string, unknown>>(synthetic(body.externalId)),
    ),
    synthetic: jest.fn(
      (
        _network: string,
        _id: string,
      ): Promise<Record<string, unknown> | null> => Promise.resolve(null),
    ),
    user: jest.fn((): Promise<Record<string, unknown> | null> =>
      Promise.resolve({
        addresses: { depositAddresses: { SOLANA: '7xDepositOfAna' } },
      }),
    ),
  };
  const service = new LocalQrPaymentsService(
    config as never,
    db as never,
    consumers as never,
    new PublicRecordTokens(config as never),
    verifications as never,
    client as never,
  );
  return { db, client, verifications, service };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the call to fail');
}

describe('LocalQrPaymentsService', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('preview', () => {
    it('locks the payment for the verified person and keeps only a hash of the destination', async () => {
      const { db, client, service } = setup();

      const view = await service.preview(ana, {
        ...INPUT,
        destination: '+51987654321',
        amount: '150.50',
        country: 'PE',
        phoneNetwork: 'YAPE',
      });

      expect(client.paymentLock).toHaveBeenCalledWith('testnet', {
        userAnyId: '10001',
        paymentDestination: '+51987654321',
        against: 'USDT',
        amount: '150.5',
        country: 'PERU',
        network: 'YAPE',
      });
      expect(view).toMatchObject({
        status: 'previewed',
        recipient: { name: 'Comercio SRL', taxIdHint: '678' },
        localAmount: '15000',
        assetAmount: '12',
        deposit: null,
      });
      expect(JSON.stringify(db.localPaymentsQrPayment.rows)).not.toContain(
        '987654321',
      );
    });

    it('asks for an amount when the QR has none, keeping nothing', async () => {
      const { db, client, service } = setup();
      client.paymentLock.mockResolvedValueOnce(
        lock({ code: '', paymentAssetAmount: '0', paymentAgainstAmount: '0' }),
      );
      const error = await failure(service.preview(ana, INPUT));
      expect(error.code).toBe(ApiErrorCode.AmountRequired);
      expect(error.getStatus()).toBe(422);
      expect(db.localPaymentsQrPayment.rows).toEqual([]);
    });

    it('refuses a funding network that cannot take the stablecoin yet, and a zero amount', async () => {
      const { client, service } = setup();
      for (const input of [
        { ...INPUT, network: 'STELLAR' as const },
        { ...INPUT, asset: 'USDT' as const, network: 'BASE' as const },
        { ...INPUT, amount: '0' },
      ]) {
        expect((await failure(service.preview(ana, input))).code).toBe(
          ApiErrorCode.ValidationFailed,
        );
      }
      expect(client.paymentLock).not.toHaveBeenCalled();
    });

    it('tells a destination the partner cannot pay', async () => {
      const { client, service } = setup();
      client.paymentLock.mockRejectedValueOnce(
        refusal(409, 'PAYMENT_DESTINATION_EXPIRED'),
      );
      expect((await failure(service.preview(ana, INPUT))).code).toBe(
        ApiErrorCode.PaymentDestinationInvalid,
      );
    });

    it('needs an active verification, and refuses the shared public key', async () => {
      const { verifications, client, service } = setup();
      verifications.operatingUser.mockRejectedValueOnce(
        ApiError.conflict(ApiErrorCode.VerificationRequired, 'not active'),
      );
      expect((await failure(service.preview(ana, INPUT))).code).toBe(
        ApiErrorCode.VerificationRequired,
      );
      expect((await failure(service.preview(publicKey, INPUT))).code).toBe(
        ApiErrorCode.AccountRequired,
      );
      expect(client.paymentLock).not.toHaveBeenCalled();
    });
  });

  describe('pay', () => {
    it('pays a preview once under its id, and answers a second call as it stands', async () => {
      const { client, service } = setup();
      const preview = await service.preview(ana, INPUT);

      const paid = await service.pay(ana, preview.id);
      const again = await service.pay(ana, preview.id);

      expect(client.qrPayment).toHaveBeenCalledTimes(1);
      expect(client.qrPayment).toHaveBeenCalledWith('testnet', {
        qrCode: 'lock-1',
        externalId: preview.id,
      });
      expect(paid.status).toBe('processing');
      expect(again.id).toBe(preview.id);
    });

    it('gives the person’s deposit address when the payment waits for the stablecoin', async () => {
      const { client, service } = setup();
      client.qrPayment.mockImplementationOnce((_network, body) =>
        Promise.resolve(
          synthetic(body.externalId, {
            stages: {
              '1': { stageType: 'DEPOSIT' },
              '2': { stageType: 'ORDER' },
            },
          }),
        ),
      );
      const preview = await service.preview(ana, INPUT);

      const paid = await service.pay(ana, preview.id);

      expect(paid.status).toBe('awaiting_deposit');
      expect(paid.deposit).toEqual({
        asset: 'USDT',
        amount: '12',
        address: '7xDepositOfAna',
        network: 'SOLANA',
      });
    });

    it('refuses a preview past its lock', async () => {
      const { db, client, service } = setup();
      const preview = await service.preview(ana, INPUT);
      db.localPaymentsQrPayment.rows[0].lockExpiresAt = new Date(
        Date.now() - 1,
      );

      const error = await failure(service.pay(ana, preview.id));

      expect(error.code).toBe(ApiErrorCode.PaymentLockExpired);
      expect(client.qrPayment).not.toHaveBeenCalled();
    });

    it('cancels a payment the partner refused', async () => {
      const { db, client, service } = setup();
      const preview = await service.preview(ana, INPUT);
      client.qrPayment.mockRejectedValueOnce(
        refusal(409, 'PAYMENT_MAX_AMOUNT'),
      );

      const error = await failure(service.pay(ana, preview.id));

      expect(error.code).toBe(ApiErrorCode.PaymentDestinationInvalid);
      expect(db.localPaymentsQrPayment.rows[0].status).toBe('cancelled');
    });

    it('keeps a payment the partner did not answer as creating, and finds it on the next read', async () => {
      const { db, client, service } = setup();
      const preview = await service.preview(ana, INPUT);
      client.qrPayment.mockRejectedValueOnce(
        ApiError.badGateway(ApiErrorCode.ProviderUnavailable, 'no answer'),
      );
      await failure(service.pay(ana, preview.id));
      expect(db.localPaymentsQrPayment.rows[0].status).toBe('creating');

      db.localPaymentsQrPayment.rows[0].checkedAt = new Date(0);
      client.synthetic.mockResolvedValueOnce(
        synthetic(preview.id, { status: 'COMPLETED' }),
      );
      expect((await service.view(ana, preview.id)).status).toBe('completed');
    });

    it('answers another account’s or network’s payment as missing', async () => {
      const { service } = setup();
      const preview = await service.preview(ana, INPUT);
      for (const caller of [bruno, anaProduction]) {
        expect(
          (await failure(service.pay(caller, preview.id))).getStatus(),
        ).toBe(404);
        expect(
          (await failure(service.view(caller, preview.id))).getStatus(),
        ).toBe(404);
      }
    });
  });

  describe('reports from the partner', () => {
    it('applies a synthetic to a payment under way, never to a mere preview', async () => {
      const { db, service } = setup();
      const preview = await service.preview(ana, INPUT);
      const done = readSynthetic(
        synthetic(preview.id, { status: 'COMPLETED' }),
      );

      await expect(service.applyReported('testnet', done)).resolves.toBe(false);
      await service.pay(ana, preview.id);
      await expect(service.applyReported('testnet', done)).resolves.toBe(true);
      expect(db.localPaymentsQrPayment.rows[0].status).toBe('completed');
      await expect(service.applyReported('public', done)).resolves.toBe(false);
    });

    it('adds up refunds and reads the payment back', async () => {
      const { db, client, service } = setup();
      const preview = await service.preview(ana, INPUT);
      await service.pay(ana, preview.id);
      const syntheticId = `syn_${preview.id}`;
      client.synthetic.mockResolvedValue(
        synthetic(preview.id, { status: 'COMPLETED' }),
      );

      await service.applyRefund('testnet', { syntheticId, amount: '2.5' });
      await service.applyRefund('testnet', { syntheticId, amount: '0.25' });

      expect(db.localPaymentsQrPayment.rows[0].refundedAmount).toBe('2.75');
      expect(client.synthetic).toHaveBeenCalledWith('testnet', syntheticId);
      await expect(
        service.applyRefund('public', { syntheticId, amount: '1' }),
      ).resolves.toBe(false);
    });
  });

  it('lists the caller’s payments on the key’s network, newest first', async () => {
    const { service } = setup();
    const first = await service.preview(ana, INPUT);
    const second = await service.preview(ana, INPUT);
    await service.preview(bruno, INPUT);
    const listed = await service.list(ana, { take: 20, skip: 0 });
    expect(listed.total).toBe(2);
    expect(listed.data.map((p) => p.id)).toEqual([second.id, first.id]);
  });
});
