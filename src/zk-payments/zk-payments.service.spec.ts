import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import type { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import type { AppConfig, ZkNetworkConfig } from '@/config/configuration';
import type { PrismaService } from '@/prisma/prisma.service';
import type { ConfidentialSdk } from '@/zk-payments/confidential-sdk';
import { ZkNetworksService } from '@/zk-payments/zk-networks.service';
import { ZkPaymentsService } from '@/zk-payments/zk-payments.service';

const TOKEN = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const MERCHANT = 'GACAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAJJHP';
const FEE_ACCOUNT = 'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
const FEE_WALLET = 'GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI';

const ZK: ZkNetworkConfig = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  token: TOKEN,
  auditorRegistry: 'CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ',
  verifier: 'CABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGCK3',
  underlying: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  auditorSecret: '0f'.repeat(32),
  feeAccount: FEE_ACCOUNT,
  deployedAtLedger: 5387137,
};

const devKey: GatewayConsumer = {
  username: 'cosmos_merchant',
  credentialId: 'cred_1',
  environment: 'dev',
  role: 'admin',
  permissions: [],
  organizationId: null,
  plan: null,
  planSwapFeeBps: null,
};
const prodKey: GatewayConsumer = { ...devKey, environment: 'prod' };

function setup() {
  const created: Record<string, unknown>[] = [];
  const prisma = {
    zkPayment: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: 'zkp_1',
          status: 'PENDING',
          payer: null,
          paymentTxHash: null,
          feeTxHash: null,
          settledAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        created.push(row);
        return Promise.resolve(row);
      }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const consumers = {
    resolve: jest.fn().mockResolvedValue({ id: 'consumer_1' }),
  };
  const sdk = {
    account: jest.fn().mockResolvedValue({ registered: true, auditorId: 0 }),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'zkPayments'
        ? { testnet: ZK, public: null }
        : { network: 'testnet' },
    ),
  } as unknown as ConfigService<AppConfig, true>;
  const service = new ZkPaymentsService(
    config,
    prisma as unknown as PrismaService,
    consumers as unknown as ConsumerResolverService,
    new ZkNetworksService(config),
    sdk as unknown as ConfidentialSdk,
  );
  return { service, prisma, sdk, created };
}

async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (err) {
    if (err instanceof ApiError) return err.code;
    throw err;
  }
  throw new Error('expected a refusal');
}

describe('ZkPaymentsService', () => {
  describe('getConfig', () => {
    it("describes the API key's network", () => {
      const { service } = setup();
      expect(service.getConfig(devKey)).toMatchObject({
        enabled: true,
        network: 'testnet',
        token: { contractId: TOKEN, symbol: 'XLM', decimals: 7 },
        auditorId: 0,
        feeBps: 18,
        feeAccount: FEE_ACCOUNT,
      });
      expect(service.getConfig(prodKey)).toMatchObject({
        enabled: false,
        network: 'public',
        token: null,
      });
    });
  });

  describe('create', () => {
    it('prices, checks the recipient on-chain and stores the payment', async () => {
      const { service, prisma, sdk } = setup();
      const before = Date.now();
      const payment = await service.create(devKey, {
        amount: '25.5000000',
        recipient: MERCHANT,
        description: 'Order #24',
      });
      expect(sdk.account).toHaveBeenCalledWith(ZK, MERCHANT);
      const data = prisma.zkPayment.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        consumerId: 'consumer_1',
        network: 'testnet',
        tokenContract: TOKEN,
        amount: '25.5',
        netAmount: '25.4541',
        feeAmount: '0.0459',
        feeBps: 18,
        recipient: MERCHANT,
        feeAccount: FEE_ACCOUNT,
        description: 'Order #24',
      });
      // A minted key when the request names none.
      expect(data.idempotencyKey).toMatch(/^zkp_[0-9a-f]{32}$/);
      // The default lifetime: 60 minutes.
      const expires = (data.expiresAt as Date).getTime();
      expect(expires).toBeGreaterThanOrEqual(before + 60 * 60_000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 60 * 60_000);
      expect(payment).not.toHaveProperty('consumerId');
      expect(payment.status).toBe('PENDING');
    });

    it('honours expiresInMinutes', async () => {
      const { service, prisma } = setup();
      const before = Date.now();
      await service.create(devKey, {
        amount: '1',
        recipient: MERCHANT,
        expiresInMinutes: 5,
      });
      const data = prisma.zkPayment.create.mock.calls[0][0].data as {
        expiresAt: Date;
      };
      expect(data.expiresAt.getTime()).toBeGreaterThanOrEqual(
        before + 5 * 60_000,
      );
      expect(data.expiresAt.getTime()).toBeLessThan(before + 6 * 60_000);
    });

    it('refuses a network private payments do not run on, before anything else', async () => {
      const { service, sdk, prisma } = setup();
      expect(
        await codeOf(
          service.create(prodKey, { amount: '25', recipient: MERCHANT }),
        ),
      ).toBe(ApiErrorCode.NetworkUnsupported);
      expect(sdk.account).not.toHaveBeenCalled();
      expect(prisma.zkPayment.create).not.toHaveBeenCalled();
    });

    it.each(['0.0000001', '0', '922337203685.4775808'])(
      'refuses %s: it leaves the merchant nothing, or no operation can carry it',
      async (amount) => {
        const { service } = setup();
        expect(
          await codeOf(service.create(devKey, { amount, recipient: MERCHANT })),
        ).toBe(ApiErrorCode.InvalidAmount);
      },
    );

    it('refuses the fee account as the recipient', async () => {
      const { service } = setup();
      expect(
        await codeOf(
          service.create(devKey, { amount: '25', recipient: FEE_ACCOUNT }),
        ),
      ).toBe(ApiErrorCode.ValidationFailed);
    });

    it.each([
      ['not registered', { registered: false, auditorId: null }],
      ['registered under another auditor', { registered: true, auditorId: 1 }],
    ])('refuses a recipient %s', async (_label, account) => {
      const { service, sdk, prisma } = setup();
      sdk.account.mockResolvedValue(account);
      expect(
        await codeOf(
          service.create(devKey, { amount: '25', recipient: MERCHANT }),
        ),
      ).toBe(ApiErrorCode.RecipientNotRegistered);
      expect(prisma.zkPayment.create).not.toHaveBeenCalled();
    });

    it('takes the Idempotency-Key header over the body', async () => {
      const { service, prisma } = setup();
      await service.create(
        devKey,
        { amount: '25', recipient: MERCHANT, idempotencyKey: 'from-body' },
        '  from-header  ',
      );
      expect(prisma.zkPayment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            consumerId_idempotencyKey: {
              consumerId: 'consumer_1',
              idempotencyKey: 'from-header',
            },
          },
        }),
      );
    });

    it('replays the stored payment for the same request, without the chain', async () => {
      const { service, prisma, sdk } = setup();
      const stored = {
        id: 'zkp_stored',
        status: 'PENDING',
        network: 'testnet',
        amount: '25',
        recipient: MERCHANT,
        description: null,
        expiresAt: new Date(Date.now() + 60_000),
      };
      prisma.zkPayment.findUnique.mockResolvedValue(stored);
      const replay = await service.create(devKey, {
        amount: '25.0',
        recipient: MERCHANT,
        idempotencyKey: 'order-24',
      });
      expect(replay.id).toBe('zkp_stored');
      expect(sdk.account).not.toHaveBeenCalled();
      expect(prisma.zkPayment.create).not.toHaveBeenCalled();
    });

    it('answers 409 for the same key with another request', async () => {
      const { service, prisma } = setup();
      prisma.zkPayment.findUnique.mockResolvedValue({
        id: 'zkp_stored',
        status: 'PENDING',
        network: 'testnet',
        amount: '30',
        recipient: MERCHANT,
        description: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(
        await codeOf(
          service.create(devKey, {
            amount: '25',
            recipient: MERCHANT,
            idempotencyKey: 'order-24',
          }),
        ),
      ).toBe(ApiErrorCode.IdempotencyConflict);
    });

    describe('with a merchant fee', () => {
      // 1.5% plus 0.25 XLM of 100 XLM: 1.75 XLM.
      const merchantFee = {
        bps: 150,
        fixed: '0.25',
        wallet: FEE_WALLET,
        paidBy: 'payer' as const,
      };

      it("stores it, prices the payer's total and checks the wallet on-chain", async () => {
        const { service, prisma, sdk } = setup();
        const payment = await service.create(devKey, {
          amount: '100',
          recipient: MERCHANT,
          merchantFee,
        });
        expect(sdk.account).toHaveBeenCalledWith(ZK, MERCHANT);
        expect(sdk.account).toHaveBeenCalledWith(ZK, FEE_WALLET);
        const data = prisma.zkPayment.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
          amount: '101.75',
          netAmount: '99.82',
          feeAmount: '0.18',
          merchantFee: {
            bps: 150,
            fixed: '0.25',
            amount: '1.75',
            asset: 'XLM',
            wallet: FEE_WALLET,
            paidBy: 'payer',
          },
        });
        expect(payment.merchantFee).toMatchObject({ amount: '1.75' });
      });

      it('takes it from the amount when the recipient pays it', async () => {
        const { service, prisma } = setup();
        await service.create(devKey, {
          amount: '100',
          recipient: MERCHANT,
          merchantFee: { ...merchantFee, paidBy: 'recipient' },
        });
        expect(prisma.zkPayment.create.mock.calls[0][0].data).toMatchObject({
          amount: '100',
          netAmount: '98.07',
          feeAmount: '0.18',
        });
      });

      it.each([
        ['the recipient', MERCHANT],
        ["Cosmos Pay's fee account", FEE_ACCOUNT],
      ])('refuses %s as its wallet', async (_label, wallet) => {
        const { service, prisma } = setup();
        expect(
          await codeOf(
            service.create(devKey, {
              amount: '100',
              recipient: MERCHANT,
              merchantFee: { ...merchantFee, wallet },
            }),
          ),
        ).toBe(ApiErrorCode.ValidationFailed);
        expect(prisma.zkPayment.create).not.toHaveBeenCalled();
      });

      it('refuses a wallet the token does not know, before storing anything', async () => {
        const { service, prisma, sdk } = setup();
        sdk.account.mockImplementation((_zk: unknown, address: string) =>
          Promise.resolve(
            address === FEE_WALLET
              ? { registered: false, auditorId: null }
              : { registered: true, auditorId: 0 },
          ),
        );
        expect(
          await codeOf(
            service.create(devKey, {
              amount: '100',
              recipient: MERCHANT,
              merchantFee,
            }),
          ),
        ).toBe(ApiErrorCode.RecipientNotRegistered);
        expect(prisma.zkPayment.create).not.toHaveBeenCalled();
      });

      it('refuses a fee that rounds to nothing', async () => {
        const { service } = setup();
        expect(
          await codeOf(
            service.create(devKey, {
              amount: '0.0001',
              recipient: MERCHANT,
              merchantFee: { bps: 1, wallet: FEE_WALLET },
            }),
          ),
        ).toBe(ApiErrorCode.InvalidAmount);
      });

      it('answers 409 when the stored payment had no merchant fee', async () => {
        const { service, prisma } = setup();
        prisma.zkPayment.findUnique.mockResolvedValue({
          id: 'zkp_stored',
          status: 'PENDING',
          network: 'testnet',
          amount: '100',
          recipient: MERCHANT,
          description: null,
          merchantFee: null,
          expiresAt: new Date(Date.now() + 60_000),
        });
        expect(
          await codeOf(
            service.create(devKey, {
              amount: '100',
              recipient: MERCHANT,
              idempotencyKey: 'order-24',
              merchantFee: { ...merchantFee, paidBy: 'recipient' },
            }),
          ),
        ).toBe(ApiErrorCode.IdempotencyConflict);
      });
    });

    it('holds the loser of a create race to the same replay rule', async () => {
      const { service, prisma } = setup();
      prisma.zkPayment.create.mockRejectedValue(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      prisma.zkPayment.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'zkp_winner',
          status: 'PENDING',
          network: 'testnet',
          amount: '25',
          recipient: MERCHANT,
          description: null,
          expiresAt: new Date(Date.now() + 60_000),
        });
      const result = await service.create(devKey, {
        amount: '25',
        recipient: MERCHANT,
        idempotencyKey: 'order-24',
      });
      expect(result.id).toBe('zkp_winner');
    });
  });

  describe('reads', () => {
    it('lists the consumer payments with the status as it reads now', async () => {
      const { service, prisma } = setup();
      prisma.zkPayment.findMany.mockResolvedValue([
        {
          id: 'zkp_old',
          status: 'PENDING',
          expiresAt: new Date(Date.now() - 1000),
        },
      ]);
      prisma.zkPayment.count.mockResolvedValue(1);
      const page = await service.findAll(devKey, {
        status: 'EXPIRED',
        take: 20,
        skip: 0,
      });
      expect(page).toMatchObject({ total: 1, take: 20, skip: 0 });
      expect(page.data[0].status).toBe('EXPIRED');
      const where = prisma.zkPayment.findMany.mock.calls[0][0].where as Record<
        string,
        unknown
      >;
      expect(where.consumer).toEqual({ apisixUsername: 'cosmos_merchant' });
      expect(where.OR).toBeDefined();
      // Only the key's own network: a production key never lists a testnet payment.
      expect(where.network).toBe('testnet');
      expect(prisma.zkPayment.count.mock.calls[0][0].where).toEqual(where);
    });

    it("is a 404 for a payment that is not the consumer's", async () => {
      const { service, prisma } = setup();
      expect(await codeOf(service.findOne(devKey, 'zkp_x'))).toBe(
        ApiErrorCode.NotFound,
      );
      expect(prisma.zkPayment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'zkp_x',
            consumer: { apisixUsername: 'cosmos_merchant' },
            network: 'testnet',
          },
        }),
      );
    });

    it('reads one payment by its id only on the network the key targets', async () => {
      const { service, prisma } = setup();
      // A test-network payment of the account, and a fake that answers a `where`
      // the way Postgres would: every field it names must match.
      const row = {
        id: 'zkp_testnet',
        network: 'testnet',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60_000),
      };
      const owner = 'cosmos_merchant';
      prisma.zkPayment.findFirst.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.id === row.id &&
            where.consumer?.apisixUsername === owner &&
            (where.network === undefined || where.network === row.network)
            ? row
            : null,
        ),
      );

      // The same account's production key: the 404 of a missing payment.
      expect(await codeOf(service.findOne(prodKey, row.id))).toBe(
        ApiErrorCode.NotFound,
      );
      // Its sandbox key still reads it.
      await expect(service.findOne(devKey, row.id)).resolves.toMatchObject({
        id: row.id,
        status: 'PENDING',
      });
    });
  });
});
