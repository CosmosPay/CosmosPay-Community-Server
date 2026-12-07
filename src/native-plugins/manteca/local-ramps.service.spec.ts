import { Logger } from '@nestjs/common';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { PublicRecordTokens } from '@/common/public-record-token';
import { UpstreamStatusError } from '@/common/upstream-http';
import {
  LocalRampsService,
  type OpenRampInput,
} from '@/native-plugins/manteca/local-ramps.service';
import { readSynthetic } from '@/native-plugins/manteca/local-ramp';
import { RAMP_REFRESH_MS } from '@/native-plugins/manteca/manteca.constants';
import { mantecaDb } from '@/native-plugins/manteca/manteca-memory-db.fake-spec';

const SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

const key = (
  username: string,
  environment: 'prod' | 'dev' = 'dev',
  role: GatewayConsumer['role'] = 'user',
): GatewayConsumer => ({
  username,
  credentialId: null,
  environment,
  role,
  permissions: ['onramp:read', 'onramp:write'],
  organizationId: null,
  plan: null,
  planSwapFeeBps: null,
});
const ana = key('cosmos_ana');
const anaProduction = key('cosmos_ana', 'prod');
const bruno = key('cosmos_bruno');
const publicKey = key('cosmos_public', 'dev', 'public');

const BUY: OpenRampInput = {
  side: 'buy',
  asset: 'USDC',
  currency: 'ARS',
  amount: '15000',
  amountUnit: 'fiat',
  network: 'SOLANA',
  address: SOLANA,
};

const SELL: OpenRampInput = {
  side: 'sell',
  asset: 'USDC',
  currency: 'ARS',
  amount: '10',
  amountUnit: 'token',
  network: 'SOLANA',
  payout: { address: '0000003100010000000001' },
};

const synthetic = (
  externalId: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: `syn_${externalId}`,
  numberId: '5001',
  externalId,
  type: 'RAMP_OPERATION',
  status: 'ACTIVE',
  currentStage: 1,
  details: {
    assetAmount: '12.3406',
    againstAmount: '15000',
    price: '1215.5',
    depositAddress: '0000003100099999999999',
  },
  stages: { '1': { stageType: 'DEPOSIT' }, '2': { stageType: 'ORDER' } },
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
    price: jest.fn((): Promise<Record<string, unknown> | null> =>
      Promise.resolve({
        ticker: 'USDC_ARS',
        buy: '1200',
        sell: '1150',
        effectivePrice: { buy: '1215.5', sell: '1140' },
      }),
    ),
    rampOn: jest.fn((_network: string, body: { externalId: string }) =>
      Promise.resolve<Record<string, unknown>>(synthetic(body.externalId)),
    ),
    rampOff: jest.fn((_network: string, body: { externalId: string }) =>
      Promise.resolve<Record<string, unknown>>(
        synthetic(body.externalId, {
          details: { assetAmount: '10', againstAmount: '11400', price: '1140' },
        }),
      ),
    ),
    synthetic: jest.fn(
      (
        _network: string,
        _id: string,
      ): Promise<Record<string, unknown> | null> => Promise.resolve(null),
    ),
    user: jest.fn((): Promise<Record<string, unknown> | null> =>
      Promise.resolve({
        numberId: '10001',
        addresses: { depositAddresses: { SOLANA: '7xDepositOfAna' } },
      }),
    ),
  };
  const service = new LocalRampsService(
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

describe('LocalRampsService', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('quote', () => {
    it('prices the side with the person’s fees and estimates the other side', async () => {
      const { client, service } = setup();

      const quote = await service.quote(ana, {
        side: 'buy',
        asset: 'USDC',
        currency: 'ARS',
        amount: '15000',
        amountUnit: 'fiat',
      });

      expect(client.price).toHaveBeenCalledWith('testnet', 'USDC_ARS', '10001');
      expect(quote).toMatchObject({
        price: '1215.5',
        fiatAmount: '15000',
        tokenAmount: '12.3406',
      });
    });

    it('prices without fees before a verification exists', async () => {
      const { client, verifications, service } = setup();
      verifications.userNumber.mockResolvedValueOnce(null);
      await service.quote(ana, {
        side: 'sell',
        asset: 'USDC',
        currency: 'ARS',
        amount: '10',
        amountUnit: 'token',
      });
      expect(client.price).toHaveBeenCalledWith('testnet', 'USDC_ARS', null);
    });

    it('refuses a pair the partner does not price, and a bad amount', async () => {
      const { client, service } = setup();
      client.price.mockResolvedValueOnce(null);
      const unpriced = await failure(
        service.quote(ana, {
          side: 'buy',
          asset: 'USDT',
          currency: 'PEN',
          amount: '100',
          amountUnit: 'fiat',
        }),
      );
      expect(unpriced.code).toBe(ApiErrorCode.ValidationFailed);
      const bad = await failure(
        service.quote(ana, {
          side: 'buy',
          asset: 'USDC',
          currency: 'ARS',
          amount: '10.001',
          amountUnit: 'fiat',
        }),
      );
      expect(bad.message).toMatch(/2 decimals/);
    });
  });

  describe('open', () => {
    it('opens a purchase under the row’s id and shows where to transfer', async () => {
      const { db, client, service } = setup();

      const view = await service.open(ana, BUY, null);

      const [row] = db.localPaymentsRamp.rows;
      expect(client.rampOn).toHaveBeenCalledWith('testnet', {
        userAnyId: '10001',
        externalId: row.id,
        asset: 'USDC',
        against: 'ARS',
        againstAmount: '15000',
        destination: { address: SOLANA, network: 'SOLANA' },
        preferDepositAddress: true,
      });
      expect(view).toMatchObject({
        id: row.id,
        side: 'buy',
        status: 'awaiting_deposit',
        address: SOLANA,
        tokenAmount: '12.3406',
        deposit: {
          kind: 'fiat',
          asset: 'ARS',
          amount: '15000',
          address: '0000003100099999999999',
        },
      });
      expect(row.syntheticId).toBe(`syn_${String(row.id)}`);
    });

    it('opens a sale to the person’s own account, keeping four characters of it, and gives their deposit address', async () => {
      const { db, client, service } = setup();

      const view = await service.open(ana, SELL, null);

      const [row] = db.localPaymentsRamp.rows;
      expect(client.rampOff).toHaveBeenCalledWith('testnet', {
        userAnyId: '10001',
        externalId: row.id,
        asset: 'USDC',
        against: 'ARS',
        assetAmount: '10',
        destination: {
          address: '0000003100010000000001',
          network: 'BANK_TRANSFER',
        },
      });
      expect(row.payoutHint).toBe('0001');
      expect(JSON.stringify(row)).not.toContain('0000003100010000000001');
      expect(view.deposit).toEqual({
        kind: 'crypto',
        asset: 'USDC',
        amount: '10',
        address: '7xDepositOfAna',
        alias: null,
        network: 'SOLANA',
        expiresAt: null,
      });
      expect(view.payout).toEqual({
        network: 'BANK_TRANSFER',
        accountHint: '0001',
      });
    });

    it('checks the terms before anything is written or sent', async () => {
      const { db, client, service } = setup();
      const cases: [OpenRampInput, RegExp][] = [
        [
          { ...BUY, address: '0xnot-solana' },
          /address must be an account on SOLANA/,
        ],
        [{ ...BUY, address: undefined }, /address must be an account/],
        [
          { ...BUY, payout: { address: '0000003100010000000001' } },
          /payout is for a sale/,
        ],
        [
          { ...BUY, asset: 'USDT', network: 'BASE' },
          /USDT is not carried on BASE/,
        ],
        [{ ...SELL, network: 'STELLAR' }, /cannot be funded on STELLAR/],
        [{ ...SELL, payout: undefined }, /payout is required/],
        [{ ...SELL, address: SOLANA }, /address is for a purchase/],
        [
          { ...SELL, payout: { address: '123456', network: 'PIX' } },
          /payout.network must be one of BANK_TRANSFER/,
        ],
        [
          { ...SELL, currency: 'CLP', payout: { address: '123456' } },
          /bankCode and payout.accountType are required for CLP/,
        ],
        [{ ...BUY, amount: '0' }, /greater than zero/],
      ];
      for (const [input, message] of cases) {
        const error = await failure(service.open(ana, input, null));
        expect(error.code).toBe(ApiErrorCode.ValidationFailed);
        expect(error.message).toMatch(message);
      }
      expect(db.localPaymentsRamp.rows).toEqual([]);
      expect(client.rampOn).not.toHaveBeenCalled();
      expect(client.rampOff).not.toHaveBeenCalled();
    });

    it('needs an active verification', async () => {
      const { db, verifications, service } = setup();
      verifications.operatingUser.mockRejectedValueOnce(
        ApiError.conflict(ApiErrorCode.VerificationRequired, 'not active'),
      );
      const error = await failure(service.open(ana, BUY, null));
      expect(error.code).toBe(ApiErrorCode.VerificationRequired);
      expect(db.localPaymentsRamp.rows).toEqual([]);
    });

    it('answers the same ramp for the same key and terms, and refuses the key for other terms', async () => {
      const { client, service } = setup();
      const first = await service.open(ana, BUY, 'k1');
      const again = await service.open(ana, BUY, 'k1');
      expect(again.id).toBe(first.id);
      expect(client.rampOn).toHaveBeenCalledTimes(1);

      const conflict = await failure(
        service.open(ana, { ...BUY, amount: '20000' }, 'k1'),
      );
      expect(conflict.code).toBe(ApiErrorCode.IdempotencyConflict);

      // Another consumer and another network have keys of their own.
      await service.open(bruno, BUY, 'k1');
      await service.open(anaProduction, BUY, 'k1');
      expect(client.rampOn).toHaveBeenCalledTimes(3);
    });

    it('refuses an Idempotency-Key that is too long', async () => {
      const { service } = setup();
      const error = await failure(service.open(ana, BUY, 'k'.repeat(129)));
      expect(error.code).toBe(ApiErrorCode.ValidationFailed);
    });

    it('drops the row on a refusal, so the same key can be tried again', async () => {
      const { db, client, service } = setup();
      client.rampOn.mockRejectedValueOnce(refusal(400, 'INVALID_PARAMS'));

      const error = await failure(service.open(ana, BUY, 'k1'));

      expect(error.code).toBe(ApiErrorCode.ProviderError);
      expect(error.message).not.toMatch(/INVALID_PARAMS/);
      expect(db.localPaymentsRamp.rows).toEqual([]);
      await expect(service.open(ana, BUY, 'k1')).resolves.toMatchObject({
        status: 'awaiting_deposit',
      });
    });

    it('keeps the row when the partner did not answer, and finds the synthetic by its id on the next read', async () => {
      const { db, client, service } = setup();
      client.rampOn.mockRejectedValueOnce(
        ApiError.badGateway(
          ApiErrorCode.ProviderUnavailable,
          'Could not reach the regional payments partner.',
        ),
      );
      await failure(service.open(ana, BUY, null));
      const [row] = db.localPaymentsRamp.rows;
      expect(row.status).toBe('creating');

      client.synthetic.mockResolvedValueOnce(synthetic(String(row.id)));
      const view = await service.view(ana, String(row.id));

      expect(client.synthetic).toHaveBeenCalledWith('testnet', row.id);
      expect(view.status).toBe('awaiting_deposit');
    });

    it('adopts the synthetic the partner says already exists under the row’s id', async () => {
      const { db, client, service } = setup();
      client.rampOn.mockRejectedValueOnce(refusal(409, 'SYNTHETIC_EXISTS'));
      client.synthetic.mockImplementationOnce((_network: string, id: string) =>
        Promise.resolve(synthetic(id)),
      );

      const view = await service.open(ana, BUY, null);

      expect(view.status).toBe('awaiting_deposit');
      expect(db.localPaymentsRamp.rows[0].syntheticId).toBe(
        `syn_${String(db.localPaymentsRamp.rows[0].id)}`,
      );
    });

    it('refuses the shared public key before anything is written or sent', async () => {
      const { db, client, service } = setup();
      const error = await failure(service.open(publicKey, BUY, null));
      expect(error.code).toBe(ApiErrorCode.AccountRequired);
      expect(db.localPaymentsRamp.rows).toEqual([]);
      expect(client.rampOn).not.toHaveBeenCalled();
    });
  });

  describe('view and list', () => {
    it('serves a fresh ramp as stored, refreshes a stale open one, and never asks again once final', async () => {
      const { db, client, service } = setup();
      const opened = await service.open(ana, BUY, null);
      await service.view(ana, opened.id);
      expect(client.synthetic).not.toHaveBeenCalled();

      db.localPaymentsRamp.rows[0].checkedAt = new Date(
        Date.now() - RAMP_REFRESH_MS - 1,
      );
      client.synthetic.mockResolvedValueOnce(
        synthetic(opened.id, { status: 'COMPLETED' }),
      );
      expect((await service.view(ana, opened.id)).status).toBe('completed');

      db.localPaymentsRamp.rows[0].checkedAt = new Date(0);
      await service.view(ana, opened.id);
      expect(client.synthetic).toHaveBeenCalledTimes(1);
    });

    it('answers another account’s or another network’s ramp as missing', async () => {
      const { service } = setup();
      const opened = await service.open(ana, BUY, null);
      for (const caller of [bruno, anaProduction]) {
        const error = await failure(service.view(caller, opened.id));
        expect(error.getStatus()).toBe(404);
      }
    });

    it('lists the caller’s ramps on the key’s network, newest first, without calling the partner', async () => {
      const { client, service } = setup();
      const first = await service.open(ana, BUY, null);
      const second = await service.open(ana, SELL, null);
      await service.open(bruno, BUY, null);
      await service.open(anaProduction, BUY, null);

      const listed = await service.list(ana, { take: 20, skip: 0 });

      expect(listed.total).toBe(2);
      expect(listed.data.map((ramp) => ramp.id)).toEqual([second.id, first.id]);
      expect(client.synthetic).not.toHaveBeenCalled();
    });
  });

  describe('applyReported', () => {
    it('applies a newer report to the network’s ramp and ignores an older one', async () => {
      const { db, service } = setup();
      const opened = await service.open(ana, BUY, null);
      const row = db.localPaymentsRamp.rows[0];

      await expect(
        service.applyReported(
          'testnet',
          readSynthetic(
            synthetic(opened.id, {
              status: 'COMPLETED',
              updatedAt: '2026-12-03T16:00:00.000Z',
            }),
          ),
        ),
      ).resolves.toBe(true);
      expect(row.status).toBe('completed');

      await expect(
        service.applyReported(
          'testnet',
          readSynthetic(
            synthetic(opened.id, {
              status: 'CANCELLED',
              updatedAt: '2026-12-03T15:30:00.000Z',
            }),
          ),
        ),
      ).resolves.toBe(false);
      expect(row.status).toBe('completed');

      await expect(
        service.applyReported(
          'public',
          readSynthetic(synthetic(opened.id, { status: 'CANCELLED' })),
        ),
      ).resolves.toBe(false);
    });
  });
});
