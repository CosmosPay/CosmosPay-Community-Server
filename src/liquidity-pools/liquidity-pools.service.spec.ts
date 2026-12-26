import { StellarAccountLoader } from '@/stellar/account-loader.service';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import {
  Account,
  Asset,
  Keypair,
  LiquidityPoolAsset,
  LiquidityPoolFeeV18,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  getLiquidityPoolId,
} from '@stellar/stellar-sdk';
import { HttpStatus } from '@nestjs/common';
import { EventEmitter2 } from 'eventemitter2';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { toStroops } from '@/swaps/swap-math';
import { LiquidityPoolReaderService } from '@/liquidity-pools/liquidity-pool-reader.service';
import {
  LIQUIDITY_OPERATION_PUBLIC_SELECT,
  LiquidityPoolsService,
} from '@/liquidity-pools/liquidity-pools.service';
import { LpCostBasisService } from '@/liquidity-pools/lp-cost-basis.service';
import { SettlementObserverService } from '@/observer/settlement-observer.service';
import { SignedTransactionRelay } from '@/stellar/signed-transaction-relay.service';
import { WebhookTerminalEmitter } from '@/webhooks/webhook-terminal-emitter.service';
import {
  WEBHOOK_EVENT,
  terminalEventDedupKey,
} from '@/webhooks/webhook-events';

jest.mock('qrcode', () => ({
  __esModule: true,
  default: {
    toDataURL: jest.fn().mockResolvedValue('data:image/png;base64,qq'),
  },
}));

const TX_HASH = 'ab'.repeat(32);
const POOL_ID = 'dd'.repeat(32);
const SOURCE = Keypair.random().publicKey();
const USDC_ISSUER = Keypair.random().publicKey();
const FEE_WALLET = Keypair.random().publicKey();

/** The (native, USDC) pool id, derived exactly as `deposit` derives it. */
const PAIR_POOL_ID = Buffer.from(
  getLiquidityPoolId(
    'constant_product',
    new LiquidityPoolAsset(
      Asset.native(),
      new Asset('USDC', USDC_ISSUER),
      LiquidityPoolFeeV18,
    ).getLiquidityPoolParameters(),
  ),
).toString('hex');

/**
 * A real unsigned envelope from SOURCE carrying sequence number `sequence` (and
 * an optional MEMO_ID), for rows whose envelope the service reads back: the
 * idempotency replay reads its memo, the withdraw guard its sequence.
 */
function envelope(sequence: string, memo?: string): string {
  const builder = new TransactionBuilder(
    new Account(SOURCE, (BigInt(sequence) - 1n).toString()),
    { fee: '100', networkPassphrase: Networks.TESTNET },
  )
    .addOperation(
      Operation.liquidityPoolWithdraw({
        liquidityPoolId: POOL_ID,
        amount: '1',
        minAmountA: '0',
        minAmountB: '0',
      }),
    )
    .setTimeout(300);
  if (memo) builder.addMemo(Memo.id(memo));
  return builder.build().toXDR();
}

const consumer: GatewayConsumer = {
  username: 'cosmos_u1',
  credentialId: 'cred_1',
  environment: 'dev',
  role: 'user',
  permissions: ['liquidity:write'],
  organizationId: 'org_1',
  plan: 'pro',
  planSwapFeeBps: 50,
};

function horizonReject(codes: { transaction?: string; operations?: string[] }) {
  const err: any = new Error('Horizon rejected the transaction');
  err.response = { data: { extras: { result_codes: codes } } };
  return err;
}

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (typeof where.id === 'string' && where.id !== row.id) return false;
  // The observer re-reads the rows its ranking query dealt with `id: { in }`.
  if (where.id?.in && !where.id.in.includes(row.id)) return false;
  if (where.kind && where.kind !== row.kind) return false;
  if (where.consumerId && where.consumerId !== row.consumerId) return false;
  if (where.source && where.source !== row.source) return false;
  if (where.poolId && where.poolId !== row.poolId) return false;
  if (where.network && where.network !== row.network) return false;
  if (where.sharesReceived === null && row.sharesReceived != null) return false;
  if (where.status !== undefined) {
    if (typeof where.status === 'string') {
      if (row.status !== where.status) return false;
    } else if (where.status.in && !where.status.in.includes(row.status)) {
      return false;
    }
  }
  if (
    where.expiresAt !== undefined &&
    !matchesExpiresAt(row, where.expiresAt)
  ) {
    return false;
  }
  // The in-flight guard uses `OR: [{ expiresAt: null }, { expiresAt: { gt } }]`.
  if (where.OR && !where.OR.some((clause: any) => matchesWhere(row, clause))) {
    return false;
  }
  if (where.consumer?.apisixUsername) {
    if (row.consumer?.apisixUsername !== where.consumer.apisixUsername) {
      return false;
    }
  }
  return true;
}

function matchesExpiresAt(row: any, filter: any): boolean {
  if (filter === null) return row.expiresAt == null;
  if (filter?.gt) return row.expiresAt != null && row.expiresAt > filter.gt;
  return true;
}

/** Terminal/created webhook emissions of one type, in order. */
function terminalEmits(events: EventEmitter2, type: string) {
  return (events.emit as unknown as jest.Mock).mock.calls.filter(
    ([name, payload]) => name === WEBHOOK_EVENT && payload.type === type,
  );
}

function createPrisma(seed: any[] = []) {
  const rows = seed.map((r) => ({ ...r }));
  const applySelect = (row: any, select?: any) => {
    if (!select) return { ...row };
    const out: any = {};
    for (const k of Object.keys(select)) if (select[k]) out[k] = row[k];
    return out;
  };
  const prisma: any = {
    rows,
    // findAllOperations batches [findMany, count]; the mocks already return
    // real promises, so awaiting them together is enough.
    $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    consumer: {
      // Distinct local ids per API key, so a test can withdraw a position that
      // was deposited under a different organization.
      upsert: jest.fn(async ({ where, create }: any) => ({
        ...create,
        id: where.apisixUsername === consumer.username ? 'c1' : 'c2',
        apisixUsername: where.apisixUsername,
      })),
    },
    liquidityPoolOperation: {
      findMany: jest.fn(async ({ where, select, include }: any) =>
        rows
          .filter((r) => matchesWhere(r, where))
          .map((r) => {
            const copy = applySelect(r, select);
            if (include?.consumer) copy.consumer = r.consumer;
            return copy;
          }),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = rows.find((r) => matchesWhere(r, where));
        return row ? { ...row } : null;
      }),
      count: jest.fn(
        async ({ where }: any) =>
          rows.filter((r) => matchesWhere(r, where)).length,
      ),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw new Error('not found');
        return { ...row };
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.consumerId_idempotencyKey) {
          const { consumerId, idempotencyKey } =
            where.consumerId_idempotencyKey;
          const row = rows.find(
            (r) =>
              r.consumerId === consumerId &&
              r.idempotencyKey === idempotencyKey,
          );
          return row ? { ...row } : null;
        }
        const row = rows.find((r) => r.id === where.id);
        return row ? { ...row } : null;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const matched = rows.filter((r) => matchesWhere(r, where));
        for (const row of matched) {
          const next = { ...data };
          if (next.settlementEpoch?.increment != null) {
            row.settlementEpoch =
              (row.settlementEpoch ?? 0) + next.settlementEpoch.increment;
            delete next.settlementEpoch;
          }
          Object.assign(row, next);
        }
        return { count: matched.length };
      }),
      // Simulates both unique indexes on the table:
      // @@unique([consumerId, idempotencyKey]) and @@unique([network, txHash]).
      create: jest.fn(async ({ data }: any) => {
        if (data.idempotencyKey) {
          const clash = rows.find(
            (r) =>
              r.consumerId === data.consumerId &&
              r.idempotencyKey === data.idempotencyKey,
          );
          if (clash) {
            const err: any = new Error('Unique constraint failed');
            err.code = 'P2002';
            err.meta = { target: ['consumerId', 'idempotencyKey'] };
            throw err;
          }
        }
        const hashClash = rows.find(
          (r) => r.network === data.network && r.txHash === data.txHash,
        );
        if (hashClash) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          err.meta = { target: ['network', 'txHash'] };
          throw err;
        }
        const created = {
          id: `op_${rows.length + 1}`,
          idempotencyKey: null,
          sharesReceived: null,
          settledAmountA: null,
          settledAmountB: null,
          settlementEpoch: 0,
          consumer: { apisixUsername: consumer.username },
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        rows.push(created);
        return { ...created };
      }),
    },
    // Stands in for the observer's ranking queries, which are SQL a fake
    // cannot run. These tests are about what happens to the rows they deal, so
    // the in-flight query deals every in-flight row and the FAILED re-check
    // deals every FAILED one.
    $queryRaw: jest.fn(async (sql: readonly string[]) => {
      const statuses = sql.join('?').includes("'FAILED'")
        ? ['FAILED']
        : ['PENDING', 'SUBMITTED'];
      return rows
        .filter((r) => statuses.includes(r.status))
        .map((r) => ({ id: r.id }));
    }),
    webhookEmittedEvent: uniqueEmittedEvents(),
  };
  return prisma;
}

/** Simulates the unique index on webhook_emitted_event.dedupKey (P2002). */
function uniqueEmittedEvents() {
  const keys = new Set<string>();
  const tails = new Map<string, Promise<unknown>>();
  return {
    create: jest.fn(async ({ data }: any) => {
      const prev = tails.get(data.dedupKey) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      tails.set(
        data.dedupKey,
        prev.then(
          () => gate,
          () => gate,
        ),
      );
      try {
        await prev.catch(() => undefined);
        if (keys.has(data.dedupKey)) {
          const err: any = new Error(
            'Unique constraint failed on the fields: (`dedupKey`)',
          );
          err.code = 'P2002';
          err.meta = { target: ['dedupKey'] };
          throw err;
        }
        keys.add(data.dedupKey);
        return { id: `wee_${keys.size}`, createdAt: new Date(), ...data };
      } finally {
        release();
      }
    }),
  };
}

function stellarConfig() {
  return {
    network: 'testnet',
    baseFee: '100',
    timeoutSeconds: 300,
    swap: {
      feeWallet: FEE_WALLET,
      feeBps: 50,
      slippageBps: 50,
      maxSlippageBps: 500,
    },
    horizon: { public: 'https://h', testnet: 'https://h' },
  };
}

function mockHorizonAccount(balances: any[]) {
  const account: any = new Account(SOURCE, '1');
  account.balances = balances;
  account.subentry_count = 1;
  return account;
}

const DEFAULT_BALANCES = [
  { asset_type: 'native', balance: '10000' },
  {
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    balance: '5000',
  },
  {
    asset_type: 'liquidity_pool_shares',
    liquidity_pool_id: POOL_ID,
    balance: '100',
  },
];

function makeStellar(
  overrides: {
    submitTransaction?: jest.Mock;
    effectsCall?: jest.Mock;
    txCall?: jest.Mock;
    loadAccount?: jest.Mock;
    fetchPool?: jest.Mock;
  } = {},
) {
  const effectsCall =
    overrides.effectsCall ??
    jest.fn().mockResolvedValue({
      records: [
        {
          type: 'liquidity_pool_deposited',
          shares_received: '100',
          reserves_deposited: [
            { asset: 'native', amount: '1000' },
            { asset: `USDC:${USDC_ISSUER}`, amount: '100' },
          ],
        },
      ],
    });
  const submitTransaction =
    overrides.submitTransaction ??
    jest.fn().mockResolvedValue({ hash: TX_HASH });
  const txCall =
    overrides.txCall ?? jest.fn().mockResolvedValue({ successful: true });
  const loadAccount =
    overrides.loadAccount ??
    // Fresh Account each call so the sequence stays at Horizon's view (N), not
    // N+k after a prior TransactionBuilder mutation — needed for the
    // txHash-collision tests, which depend on two builds being byte-identical.
    jest
      .fn()
      .mockImplementation(async () => mockHorizonAccount(DEFAULT_BALANCES));
  const fetchPool =
    overrides.fetchPool ??
    jest.fn().mockResolvedValue({
      id: POOL_ID,
      paging_token: '1',
      fee_bp: 30,
      total_trustlines: '2',
      total_shares: '100',
      reserves: [
        { asset: 'native', amount: '2000' },
        { asset: `USDC:${USDC_ISSUER}`, amount: '200' },
      ],
    });

  return {
    passphrase: jest.fn().mockReturnValue('Test SDF Network ; September 2015'),
    server: jest.fn().mockReturnValue({
      submitTransaction,
      effects: () => ({ forTransaction: () => ({ call: effectsCall }) }),
      transactions: () => ({ transaction: () => ({ call: txCall }) }),
      loadAccount,
      liquidityPools: () => ({
        liquidityPoolId: () => ({ call: fetchPool }),
      }),
    }),
    submitTransaction,
    effectsCall,
    txCall,
    loadAccount,
    fetchPool,
  };
}

/**
 * The service over the fakes above with its real collaborators, and the cost
 * basis service it shares with the settlement observer. Pool reads, cost basis
 * and the signed-envelope relay were extracted into those collaborators; these
 * tests still run through them rather than mocking them away.
 */
function makeService(
  config: any,
  prisma: any,
  webhooks: WebhookTerminalEmitter,
  stellar: any,
): { service: LiquidityPoolsService; basis: LpCostBasisService } {
  const accounts = new StellarAccountLoader(stellar as never);
  const basis = new LpCostBasisService(prisma, stellar);
  const service = new LiquidityPoolsService(
    config,
    prisma,
    webhooks,
    stellar,
    new ConsumerResolverService(prisma as never),
    accounts,
    new LiquidityPoolReaderService(config, stellar, accounts),
    basis,
    new SignedTransactionRelay(stellar),
  );
  return { service, basis };
}

function depositRow(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'lp_1',
    consumerId: 'c1',
    kind: 'DEPOSIT',
    status: 'PENDING',
    network: 'testnet',
    source: SOURCE,
    poolId: POOL_ID,
    assetA: 'native',
    assetAIssuer: null,
    assetB: 'USDC',
    assetBIssuer: USDC_ISSUER,
    amountA: '1000',
    amountB: '100',
    shares: null,
    sharesReceived: null,
    settledAmountA: null,
    settledAmountB: null,
    minPrice: '9.9',
    maxPrice: '10.1',
    slippageBps: 50,
    memo: null,
    idempotencyKey: null,
    feeBps: 0,
    feeAmountA: '0',
    feeAmountB: '0',
    feeWallet: null,
    xdr: 'AAAA',
    uri: 'web+stellar:tx?xdr=AAAA',
    txHash: TX_HASH,
    settlementEpoch: 0,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    consumer: { apisixUsername: consumer.username },
    ...overrides,
  };
}

describe('LiquidityPoolsService — commission engine', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: LiquidityPoolsService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = { get: () => stellarConfig() } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, events);
    ({ service } = makeService(config, prisma, webhooks, stellar));
  });

  // costBasis and captureDepositBasis moved with their code to
  // lp-cost-basis.service.spec.ts.
  describe('withdraw', () => {
    function seedSucceededDeposit() {
      prisma.rows.push(
        depositRow({
          status: 'SUCCEEDED',
          sharesReceived: '100',
          settledAmountA: '1000',
          settledAmountB: '100',
        }),
      );
    }

    it('charges commission on a withdraw with a gain', async () => {
      seedSucceededDeposit();
      const op = await service.withdraw(consumer, {
        source: SOURCE,
        poolId: POOL_ID,
        shares: '100',
        slippageBps: 0,
      });
      // Doubled reserves, full exit, 50 bps of (2000-1000) / (200-100).
      expect(op.feeAmountA).toBe('5');
      expect(op.feeAmountB).toBe('0.5');
      expect(op.feeWallet).toBe(FEE_WALLET);
      expect(op.feeBps).toBe(50);
    });

    it('stores no memo when only the commission MEMO_TEXT went on-chain', async () => {
      seedSucceededDeposit();
      const op = await service.withdraw(consumer, {
        source: SOURCE,
        poolId: POOL_ID,
        shares: '100',
        slippageBps: 0,
      });

      const built = TransactionBuilder.fromXDR(op.xdr, Networks.TESTNET) as {
        memo: { type: string };
      };
      expect(built.memo.type).toBe('text');
      expect(op.commissionMemo).not.toBeNull();
      // The column is the caller's MEMO_ID only; the label is `commissionMemo`.
      expect(op.memo).toBeNull();
    });

    it('charges nothing on a withdraw with a loss', async () => {
      seedSucceededDeposit();
      stellar.fetchPool.mockResolvedValue({
        id: POOL_ID,
        paging_token: '1',
        fee_bp: 30,
        total_trustlines: '2',
        total_shares: '100',
        reserves: [
          { asset: 'native', amount: '500' },
          { asset: `USDC:${USDC_ISSUER}`, amount: '50' },
        ],
      });
      const op = await service.withdraw(consumer, {
        source: SOURCE,
        poolId: POOL_ID,
        shares: '100',
        slippageBps: 0,
      });
      expect(op.feeAmountA).toBe('0');
      expect(op.feeAmountB).toBe('0');
      expect(op.feeWallet).toBeNull();
    });

    it('charges only the covered shares on a partial withdraw', async () => {
      seedSucceededDeposit();
      const op = await service.withdraw(consumer, {
        source: SOURCE,
        poolId: POOL_ID,
        shares: '40',
        slippageBps: 0,
      });
      expect(op.feeAmountA).toBe('2');
      expect(op.feeAmountB).toBe('0.2');
    });
  });

  describe('merchant fee', () => {
    const MERCHANT_WALLET = Keypair.random().publicKey();
    const deposit = {
      source: SOURCE,
      assetBCode: 'USDC',
      assetBIssuer: USDC_ISSUER,
      maxAmountA: '1000',
      maxAmountB: '100',
      slippageBps: 0,
    };
    /** The envelope's payments, as destination / asset code / amount. */
    const payments = (xdr: string) =>
      TransactionBuilder.fromXDR(xdr, Networks.TESTNET)
        .operations.filter((o) => o.type === 'payment')
        .map((p) => [p.destination, p.asset.getCode(), p.amount]);

    it('takes a share of each amount out of a deposit, one payment per asset', async () => {
      const op = await service.deposit(consumer, {
        ...deposit,
        merchantFee: { bps: 100, wallet: MERCHANT_WALLET },
      });
      // 1% of 1000 XLM and of 100 USDC came out: the pool gets the rest.
      expect(op.amountA).toBe('990');
      expect(op.amountB).toBe('99');
      expect(op.merchantFee).toEqual({
        bps: 100,
        fixed: '0',
        amount: '10',
        asset: 'native',
        amountB: '1',
        assetB: 'USDC',
        wallet: MERCHANT_WALLET,
        paidBy: 'recipient',
      });
      expect(payments(op.xdr)).toEqual([
        [MERCHANT_WALLET, 'XLM', '10.0000000'],
        [MERCHANT_WALLET, 'USDC', '1.0000000'],
      ]);
    });

    it.each(['0', '922337203685.4775808'])(
      'refuses %s on a deposit and on a withdrawal: no operation can carry it',
      async (amount) => {
        for (const call of [
          service.deposit(consumer, { ...deposit, maxAmountA: amount }),
          service.withdraw(consumer, {
            source: SOURCE,
            poolId: POOL_ID,
            shares: amount,
            slippageBps: 0,
          }),
        ]) {
          await expect(call).rejects.toMatchObject({ code: 'invalid_amount' });
        }
      },
    );

    it('adds it on top of a deposit the payer pays it on', async () => {
      const op = await service.deposit(consumer, {
        ...deposit,
        merchantFee: { bps: 100, wallet: MERCHANT_WALLET, paidBy: 'payer' },
      });
      expect(op.amountA).toBe('1000');
      expect(op.amountB).toBe('100');
      expect(payments(op.xdr)).toHaveLength(2);
    });

    it('takes it from a withdrawal, on its guaranteed minimums, after the plan commission', async () => {
      prisma.rows.push(
        depositRow({
          status: 'SUCCEEDED',
          sharesReceived: '100',
          settledAmountA: '1000',
          settledAmountB: '100',
        }),
      );
      const op = await service.withdraw(consumer, {
        source: SOURCE,
        poolId: POOL_ID,
        shares: '100',
        slippageBps: 0,
        merchantFee: { bps: 100, wallet: MERCHANT_WALLET },
      });
      // Full exit of 2000 / 200: 1% is 20 XLM and 2 USDC.
      expect(op.merchantFee).toMatchObject({ amount: '20', amountB: '2' });
      expect(payments(op.xdr)).toEqual([
        [FEE_WALLET, 'XLM', '5.0000000'],
        [FEE_WALLET, 'USDC', '0.5000000'],
        [MERCHANT_WALLET, 'XLM', '20.0000000'],
        [MERCHANT_WALLET, 'USDC', '2.0000000'],
      ]);
    });

    it.each([
      ['a fixed part', { bps: 100, fixed: '1', wallet: MERCHANT_WALLET }],
      ['the source as its wallet', { bps: 100, wallet: SOURCE }],
    ])('refuses %s before building anything', async (_label, merchantFee) => {
      const err = await service
        .deposit(consumer, { ...deposit, merchantFee })
        .catch((e: unknown) => e);
      expect((err as ApiError).code).toBe(ApiErrorCode.ValidationFailed);
      expect(prisma.rows).toHaveLength(0);
    });

    it('refuses a wallet that cannot receive one of the assets', async () => {
      stellar.loadAccount.mockImplementation(async (address: string) =>
        mockHorizonAccount(
          address === MERCHANT_WALLET
            ? [{ asset_type: 'native', balance: '5' }]
            : DEFAULT_BALANCES,
        ),
      );
      const err = await service
        .deposit(consumer, {
          ...deposit,
          merchantFee: { bps: 100, wallet: MERCHANT_WALLET },
        })
        .catch((e: unknown) => e);
      expect((err as ApiError).code).toBe(ApiErrorCode.TrustlineMissing);
      expect(prisma.rows).toHaveLength(0);
    });
  });
});

describe('LiquidityPoolsService responses carry only the public projection', () => {
  function build() {
    const prisma = createPrisma();
    const stellar = makeStellar();
    const config = { get: () => stellarConfig() } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, {
      emit: jest.fn(),
    } as any);
    const { service } = makeService(config, prisma, webhooks, stellar);
    return { service, prisma };
  }

  it('answers a single operation without its internal columns', async () => {
    const { service, prisma } = build();
    prisma.liquidityPoolOperation.findFirst.mockResolvedValueOnce(
      depositRow({
        sharesReceived: '5',
        settledAmountA: '1000',
        settledAmountB: '100',
        settlementEpoch: 1,
      }),
    );

    const view = await service.findOneOperation(consumer, 'lp_1');

    expect(Object.keys(view).sort()).toEqual(
      [
        ...Object.keys(LIQUIDITY_OPERATION_PUBLIC_SELECT),
        'qr',
        'commissionMemo',
      ].sort(),
    );
    for (const internal of [
      'consumerId',
      'consumer',
      'sharesReceived',
      'settledAmountA',
      'settledAmountB',
      'settlementEpoch',
    ]) {
      expect(view).not.toHaveProperty(internal);
    }
  });

  it('lists through the public select', async () => {
    const { service, prisma } = build();
    prisma.liquidityPoolOperation.count = jest.fn().mockResolvedValue(0);

    await service.findAllOperations(consumer, { take: 20, skip: 0 });

    expect(prisma.liquidityPoolOperation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: LIQUIDITY_OPERATION_PUBLIC_SELECT }),
    );
  });

  it('lists only the operations of the network the key targets, in the page and the total', async () => {
    const { service, prisma } = build();
    prisma.liquidityPoolOperation.count = jest.fn().mockResolvedValue(0);

    await service.findAllOperations(consumer, { take: 20, skip: 0 });
    await service.findAllOperations(
      { ...consumer, environment: 'prod' },
      { take: 20, skip: 0 },
    );

    const pages = prisma.liquidityPoolOperation.findMany.mock.calls
      .map(([arg]: [{ where?: { network?: string } }]) => arg?.where?.network)
      .filter(Boolean);
    const totals = prisma.liquidityPoolOperation.count.mock.calls.map(
      ([arg]: [{ where: { network: string } }]) => arg.where.network,
    );
    expect(pages).toEqual(['testnet', 'public']);
    expect(totals).toEqual(pages);
  });
});

/**
 * One operation by its id is reached only through the network the key targets, as
 * the list is. The fake table answers a `where` the way Postgres would (every
 * field it names must match), so a lookup that leaves the network out finds the
 * other network's row, and these tests fail, exactly as the real query did.
 */
describe('LiquidityPoolsService: one operation by its id, on the key network only', () => {
  const MAINNET_ID = 'lp_mainnet';
  const sandboxKey = consumer;
  const productionKey: GatewayConsumer = { ...consumer, environment: 'prod' };

  function build() {
    const prisma = createPrisma([
      depositRow({ id: MAINNET_ID, network: 'public', status: 'PENDING' }),
    ]);
    const stellar = makeStellar();
    const config = { get: () => stellarConfig() } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, {
      emit: jest.fn(),
    } as any);
    const { service } = makeService(config, prisma, webhooks, stellar);
    return { service, prisma, stellar };
  }

  async function expectNotFound(call: Promise<unknown>) {
    const err = await call.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(HttpStatus.NOT_FOUND);
  }

  it('scopes the by-id lookup to the consumer AND the key network', async () => {
    const { service, prisma } = build();
    await service.findOneOperation(productionKey, MAINNET_ID);
    expect(
      prisma.liquidityPoolOperation.findFirst.mock.calls[0][0].where,
    ).toEqual({
      id: MAINNET_ID,
      consumer: { apisixUsername: consumer.username },
      network: 'public',
    });
  });

  it("answers a sandbox key the 404 of a missing operation for the account's mainnet one, and relays nothing", async () => {
    const { service, prisma, stellar } = build();

    await expectNotFound(service.findOneOperation(sandboxKey, MAINNET_ID));
    await expectNotFound(service.submit(sandboxKey, MAINNET_ID, 'AAAA'));

    expect(stellar.submitTransaction).not.toHaveBeenCalled();
    expect(prisma.rows[0].status).toBe('PENDING');
  });

  it('still serves the production key that owns it', async () => {
    const { service } = build();
    await expect(
      service.findOneOperation(productionKey, MAINNET_ID),
    ).resolves.toMatchObject({ id: MAINNET_ID, network: 'public' });
  });
});

describe('LiquidityPoolsService.submit vs observer (issue #32 race)', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: LiquidityPoolsService;
  let costBasis: LpCostBasisService;
  let observer: SettlementObserverService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = {
      get: (key?: string) =>
        key === 'observer'
          ? { enabled: false, intervalMs: 15_000, batchSize: 50 }
          : stellarConfig(),
    } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, events);
    ({ service, basis: costBasis } = makeService(
      config,
      prisma,
      webhooks,
      stellar,
    ));
    observer = new SettlementObserverService(
      config,
      prisma,
      stellar as any,
      service,
      {} as any,
      costBasis,
      // No lock: these tests drive `reconcile` directly.
      {} as any,
    );
    // The envelope the stored operation was built from, signed: its hash matches
    // and it carries a signature, which is all the relay checks before the status.
    jest.spyOn(TransactionBuilder, 'fromXDR').mockReturnValue({
      hash: () => Buffer.from(TX_HASH, 'hex'),
      signatures: [{}],
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not degrade a liquidated operation to FAILED when Horizon returns result codes after the observer settled it', async () => {
    // The case that used to fail: observer writes SUCCEEDED + cost basis
    // during submit's Horizon round-trip; submit then treated tx_already_included
    // as a rejection and unconditionally UPDATE'd the row to FAILED, dropping
    // the deposit from cost-basis aggregation (status !== SUCCEEDED).
    const row = depositRow({ status: 'PENDING' });
    prisma.rows.push(row);

    stellar.submitTransaction.mockImplementation(async () => {
      stellar.txCall.mockResolvedValue({ successful: true });
      await (observer as any).reconcile('liquidity', 50);
      throw horizonReject({ transaction: 'tx_already_included' });
    });

    const outcome = await service.submit(consumer, row.id, 'signed-xdr');

    expect(outcome.status).toBe('SUCCEEDED');
    expect(outcome.submitted).toBe(true);
    expect(row.status).toBe('SUCCEEDED');
    expect(row.sharesReceived).toBe('100');
    expect(row.settledAmountA).toBe('1000');
    expect(row.settledAmountB).toBe('100');

    const basis = await costBasis.costBasis(SOURCE, POOL_ID, 'testnet');
    expect(basis.remainingShares).toBe(toStroops('100'));
    expect(basis.costA).toBe(toStroops('1000'));

    const succeeded = (events.emit as unknown as jest.Mock).mock.calls.filter(
      ([name, payload]) =>
        name === WEBHOOK_EVENT && payload.type === 'LIQUIDITY_SUCCEEDED',
    );
    expect(succeeded).toHaveLength(1);
  });

  it('observer FAILED must not overwrite a row submit already marked SUCCEEDED', async () => {
    const row = depositRow({
      status: 'SUCCEEDED',
      sharesReceived: '100',
      settledAmountA: '1000',
      settledAmountB: '100',
    });
    prisma.rows.push(row);

    // Stale read: observer ranked and loaded this row while it was still
    // SUBMITTED.
    prisma.$queryRaw.mockResolvedValueOnce([{ id: row.id }]);
    prisma.liquidityPoolOperation.findMany.mockResolvedValueOnce([
      {
        ...row,
        status: 'SUBMITTED',
        sharesReceived: null,
        settledAmountA: null,
        settledAmountB: null,
        consumer: { apisixUsername: consumer.username },
      },
    ]);
    stellar.txCall.mockResolvedValue({ successful: false });

    await (observer as any).reconcile('liquidity', 50);

    expect(row.status).toBe('SUCCEEDED');
    expect(row.sharesReceived).toBe('100');
    expect(row.settledAmountA).toBe('1000');
  });

  it('finalizeFailed is a no-op on SUCCEEDED and never emits LIQUIDITY_FAILED', async () => {
    const row = depositRow({
      status: 'SUCCEEDED',
      sharesReceived: '100',
      settledAmountA: '1000',
      settledAmountB: '100',
    });
    prisma.rows.push(row);

    const result = await service.finalizeFailed(row.id, consumer.username);

    expect(result.applied).toBe(false);
    expect(result.operation.status).toBe('SUCCEEDED');
    expect(row.status).toBe('SUCCEEDED');
    expect(row.sharesReceived).toBe('100');
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('finalizeExpired cannot degrade a liquidated operation', async () => {
    const row = depositRow({
      status: 'SUCCEEDED',
      sharesReceived: '50',
      settledAmountA: '500',
      settledAmountB: '50',
    });
    prisma.rows.push(row);

    const result = await service.finalizeExpired(row.id);
    expect(result.applied).toBe(false);
    expect(row.status).toBe('SUCCEEDED');
    expect(row.sharesReceived).toBe('50');
  });

  it('settles a deposit the wallet already broadcast as SUCCEEDED, with its basis, on tx_bad_seq', async () => {
    // The wallet broadcast the envelope itself (SEP-7); the merchant's submit
    // arrives before the observer's next tick and Horizon rejects the
    // re-submission. FAILED here was permanent, and the basis never captured.
    const row = depositRow({ status: 'PENDING' });
    prisma.rows.push(row);
    stellar.submitTransaction.mockRejectedValue(
      horizonReject({ transaction: 'tx_bad_seq' }),
    );
    stellar.txCall.mockResolvedValue({ successful: true });

    const outcome = await service.submit(consumer, row.id, 'signed-xdr');

    expect(outcome).toMatchObject({ submitted: true, status: 'SUCCEEDED' });
    expect(row.status).toBe('SUCCEEDED');
    expect(row.sharesReceived).toBe('100');
    expect(terminalEmits(events, 'LIQUIDITY_FAILED')).toHaveLength(0);
    expect(terminalEmits(events, 'LIQUIDITY_SUCCEEDED')).toHaveLength(1);

    await (observer as any).reconcile('liquidity', 50);
    await (observer as any).heal('liquidity');
    expect(terminalEmits(events, 'LIQUIDITY_SUCCEEDED')).toHaveLength(1);
  });

  it('leaves an operation SUBMITTED on op_underfunded while Horizon answers 404', async () => {
    const row = depositRow({ status: 'PENDING' });
    prisma.rows.push(row);
    stellar.submitTransaction.mockRejectedValue(
      horizonReject({
        transaction: 'tx_failed',
        operations: ['op_underfunded'],
      }),
    );
    stellar.txCall.mockRejectedValue({ response: { status: 404 } });

    const outcome = await service.submit(consumer, row.id, 'signed-xdr');

    expect(outcome).toMatchObject({ submitted: false, status: 'SUBMITTED' });
    expect(row.status).toBe('SUBMITTED');
    expect(terminalEmits(events, 'LIQUIDITY_FAILED')).toHaveLength(0);
  });

  it('leaves an operation SUBMITTED when the lookup itself fails', async () => {
    const row = depositRow({ status: 'PENDING' });
    prisma.rows.push(row);
    stellar.submitTransaction.mockRejectedValue(
      horizonReject({ transaction: 'tx_bad_seq' }),
    );
    stellar.txCall.mockRejectedValue(new Error('socket hang up'));

    const outcome = await service.submit(consumer, row.id, 'signed-xdr');

    expect(outcome).toMatchObject({ submitted: false, status: 'SUBMITTED' });
    expect(row.status).toBe('SUBMITTED');
    expect(row.sharesReceived).toBeNull();
    expect(terminalEmits(events, 'LIQUIDITY_FAILED')).toHaveLength(0);
    expect(terminalEmits(events, 'LIQUIDITY_SUCCEEDED')).toHaveLength(0);
  });

  it('observer heals a FAILED deposit whose transaction is on-chain: basis captured, SUCCEEDED once', async () => {
    const row = depositRow({ status: 'PENDING' });
    prisma.rows.push(row);
    await service.finalizeFailed(row.id, consumer.username);
    expect(row.status).toBe('FAILED');
    stellar.txCall.mockResolvedValue({ successful: true });

    await (observer as any).heal('liquidity');
    await (observer as any).heal('liquidity');

    expect(row.status).toBe('SUCCEEDED');
    expect(row.sharesReceived).toBe('100');
    expect(row.settledAmountA).toBe('1000');
    const basis = await costBasis.costBasis(SOURCE, POOL_ID, 'testnet');
    expect(basis.remainingShares).toBe(toStroops('100'));
    expect(terminalEmits(events, 'LIQUIDITY_FAILED')).toHaveLength(1);
    expect(terminalEmits(events, 'LIQUIDITY_SUCCEEDED')).toHaveLength(1);
    const keys = prisma.webhookEmittedEvent.create.mock.calls.map(
      ([{ data }]: any) => data.dedupKey,
    );
    expect(keys).toEqual([
      terminalEventDedupKey('LIQUIDITY_FAILED', row.id, 0),
      terminalEventDedupKey('LIQUIDITY_SUCCEEDED', row.id, 0),
    ]);
  });

  it('observer and submit in parallel emit LIQUIDITY_SUCCEEDED once (used to emit twice)', async () => {
    const row = depositRow({ status: 'PENDING' });
    prisma.rows.push(row);
    stellar.txCall.mockResolvedValue({ successful: true });
    stellar.submitTransaction.mockResolvedValue({ hash: TX_HASH });

    await Promise.all([
      service.submit(consumer, row.id, 'signed-xdr'),
      (observer as any).reconcile('liquidity', 50),
    ]);

    expect(row.status).toBe('SUCCEEDED');
    const succeeded = (events.emit as unknown as jest.Mock).mock.calls.filter(
      ([name, payload]) =>
        name === WEBHOOK_EVENT && payload.type === 'LIQUIDITY_SUCCEEDED',
    );
    expect(succeeded).toHaveLength(1);
  });
});

// ── Idempotency + cost-basis scope (back-ported from the swaps hardening) ────

const depositDto = {
  source: SOURCE,
  assetBCode: 'USDC',
  assetBIssuer: USDC_ISSUER,
  maxAmountA: '1000',
  slippageBps: 0,
};

const withdrawDto = {
  source: SOURCE,
  poolId: POOL_ID,
  shares: '100',
  slippageBps: 0,
};

/** A second organization's API key for the same Stellar account. */
const otherConsumer: GatewayConsumer = {
  ...consumer,
  username: 'cosmos_u2',
  credentialId: 'cred_2',
  organizationId: 'org_2',
};

describe('LiquidityPoolsService idempotency (issue #17, back-ported)', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: LiquidityPoolsService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = { get: () => stellarConfig() } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, events);
    ({ service } = makeService(config, prisma, webhooks, stellar));
    // Frozen clock: two builds of the same request are byte-identical, so the
    // second one collides on the unique (network, txHash) exactly as in prod.
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('two deposits with the same Idempotency-Key insert one row and emit one LIQUIDITY_CREATED', async () => {
    const first = await service.deposit(consumer, depositDto, 'dep-key-1');
    const second = await service.deposit(consumer, depositDto, 'dep-key-1');

    expect(prisma.liquidityPoolOperation.create).toHaveBeenCalledTimes(1);
    expect(second.id).toBe(first.id);
    expect(second.txHash).toBe(first.txHash);
    expect(prisma.rows).toHaveLength(1);
    expect(terminalEmits(events, 'LIQUIDITY_CREATED')).toHaveLength(1);
    // The replay is a pure read — no Horizon round-trip, no rebuild.
    expect(stellar.loadAccount).toHaveBeenCalledTimes(1);
  });

  it('deduplicates a withdraw on the same key too', async () => {
    const first = await service.withdraw(consumer, withdrawDto, 'wd-key-1');
    const second = await service.withdraw(consumer, withdrawDto, 'wd-key-1');

    expect(second.id).toBe(first.id);
    expect(prisma.rows).toHaveLength(1);
    expect(terminalEmits(events, 'LIQUIDITY_CREATED')).toHaveLength(1);
  });

  it('accepts the key in the body when no header is sent', async () => {
    const dto = { ...depositDto, idempotencyKey: 'body-key' };
    const first = await service.deposit(consumer, dto);
    const second = await service.deposit(consumer, dto);

    expect(second.id).toBe(first.id);
    expect(prisma.rows).toHaveLength(1);
    expect(prisma.rows[0].idempotencyKey).toBe('body-key');
  });

  it('lets the Idempotency-Key header win over the body field', async () => {
    await service.deposit(
      consumer,
      { ...depositDto, idempotencyKey: 'body-key' },
      'header-key',
    );
    expect(prisma.rows[0].idempotencyKey).toBe('header-key');
  });

  it('recovers the winner of a same-key race instead of surfacing P2002', async () => {
    // The winner was the same request: same pair, same slippage, no memo.
    const winner = depositRow({
      id: 'op_winner',
      idempotencyKey: 'race-key',
      txHash: 'cd'.repeat(32),
      poolId: PAIR_POOL_ID,
      slippageBps: 0,
      xdr: envelope('2'),
    });
    let keyLookups = 0;
    prisma.liquidityPoolOperation.findUnique.mockImplementation(
      async ({ where }: any) => {
        if (where.consumerId_idempotencyKey) {
          keyLookups += 1;
          // First lookup misses (the race window); once create fails, the
          // winner's row is visible.
          return keyLookups === 1 ? null : { ...winner };
        }
        return null;
      },
    );
    prisma.liquidityPoolOperation.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['consumerId', 'idempotencyKey'] },
    });

    const result = await service.deposit(consumer, depositDto, 'race-key');

    expect(result.id).toBe('op_winner');
    expect(result.txHash).toBe(winner.txHash);
    // The insert never happened, so the loser mints no second CREATED event.
    expect(terminalEmits(events, 'LIQUIDITY_CREATED')).toHaveLength(0);
  });

  it('recovers via the key even when Postgres reports the (network, txHash) target', async () => {
    // Same-key concurrent creates rebuild the same XDR, so both unique indexes
    // can fire; Postgres reports only one of them, arbitrarily. The caller must
    // still get the existing operation, not a 409.
    const winner = depositRow({
      id: 'op_winner',
      idempotencyKey: 'same-key',
      txHash: 'ef'.repeat(32),
      poolId: PAIR_POOL_ID,
      slippageBps: 0,
      xdr: envelope('2'),
    });
    let keyLookups = 0;
    prisma.liquidityPoolOperation.findUnique.mockImplementation(
      async ({ where }: any) => {
        if (where.consumerId_idempotencyKey) {
          keyLookups += 1;
          return keyLookups === 1 ? null : { ...winner };
        }
        return null;
      },
    );
    prisma.liquidityPoolOperation.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['network', 'txHash'] },
    });

    const result = await service.deposit(consumer, depositDto, 'same-key');

    expect(result.id).toBe('op_winner');
    expect(result.txHash).toBe(winner.txHash);
  });

  it('rejects a keyless byte-identical rebuild with 409 idempotency_conflict', async () => {
    // The old bare `create` accepted this: a double-submitted deposit left two
    // PENDING rows sharing one on-chain transaction.
    await service.deposit(consumer, depositDto);
    expect(prisma.rows).toHaveLength(1);

    const err = await service.deposit(consumer, depositDto).catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(HttpStatus.CONFLICT);
    expect((err as ApiError).code).toBe(ApiErrorCode.IdempotencyConflict);
    expect(prisma.rows).toHaveLength(1);
    expect(terminalEmits(events, 'LIQUIDITY_CREATED')).toHaveLength(1);
  });

  it('refuses a withdraw replay whose request differs, and describes nothing it stored', async () => {
    // Under the shared public key every wallet is one consumer, so a withdrawal
    // someone else built from this account under a guessable key must not be
    // handed back as though it were the caller's own.
    const planted = await service.withdraw(
      consumer,
      { ...withdrawDto, shares: '0.0000001' },
      'guessable-key',
    );

    const err = await service
      .withdraw(consumer, withdrawDto, 'guessable-key')
      .catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(HttpStatus.CONFLICT);
    expect((err as ApiError).code).toBe(ApiErrorCode.IdempotencyConflict);
    for (const stored of [planted.id, planted.txHash, SOURCE, POOL_ID]) {
      expect((err as ApiError).message).not.toContain(stored);
    }
    expect(prisma.rows).toHaveLength(1);
  });

  it('refuses to answer a withdraw with a deposit stored under the same key', async () => {
    // The key index does not tell the two kinds apart; this used to replay.
    await service.deposit(consumer, depositDto, 'shared-key');

    await expect(
      service.withdraw(consumer, withdrawDto, 'shared-key'),
    ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });
  });

  it('refuses a deposit replay for a different amount', async () => {
    await service.deposit(consumer, depositDto, 'amount-key');

    await expect(
      service.deposit(
        consumer,
        { ...depositDto, maxAmountA: '999' },
        'amount-key',
      ),
    ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });
  });

  it('compares the memo', async () => {
    const first = await service.withdraw(
      consumer,
      { ...withdrawDto, memo: '1' },
      'memo-key',
    );

    await expect(
      service.withdraw(consumer, { ...withdrawDto, memo: '2' }, 'memo-key'),
    ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });
    const again = await service.withdraw(
      consumer,
      { ...withdrawDto, memo: '1' },
      'memo-key',
    );
    expect(again.id).toBe(first.id);
  });

  it('persists the caller memo on a deposit, and null when none was given', async () => {
    const withMemo = await service.deposit(
      consumer,
      { ...depositDto, memo: '42' },
      'dep-memo',
    );
    const without = await service.deposit(
      consumer,
      { ...depositDto, maxAmountA: '500' },
      'dep-no-memo',
    );

    expect(prisma.rows.map((row: any) => row.memo)).toEqual(['42', null]);
    // The responses spread the row, so they carry it too.
    expect(withMemo.memo).toBe('42');
    expect(without.memo).toBeNull();
  });

  it('persists the caller memo on a withdraw', async () => {
    const op = await service.withdraw(
      consumer,
      { ...withdrawDto, memo: '7' },
      'wd-memo',
    );

    expect(prisma.rows[0].memo).toBe('7');
    expect(op.memo).toBe('7');
  });

  it('replays from the memo column without decoding the stored envelope', async () => {
    prisma.rows.push(
      depositRow({
        id: 'op_memo_column',
        kind: 'WITHDRAW',
        shares: '100',
        slippageBps: 0,
        idempotencyKey: 'column-key',
        memo: '1',
        xdr: envelope('2', '1'),
      }),
    );
    const decode = jest.spyOn(TransactionBuilder, 'fromXDR');

    const replayed = await service.withdraw(
      consumer,
      { ...withdrawDto, memo: '1' },
      'column-key',
    );
    await expect(
      service.withdraw(consumer, { ...withdrawDto, memo: '2' }, 'column-key'),
    ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });

    expect(replayed.id).toBe('op_memo_column');
    expect(decode).not.toHaveBeenCalled();
  });

  /**
   * Rows built before `20260915120000_liquidity_pool_operation_memo` have a null
   * column whatever memo they were built with. The envelope still has it.
   */
  describe('a row from before the memo column', () => {
    function legacyWithdraw(xdr: string) {
      return depositRow({
        id: 'op_legacy',
        kind: 'WITHDRAW',
        shares: '100',
        slippageBps: 0,
        idempotencyKey: 'legacy-key',
        memo: null,
        xdr,
      });
    }

    it('still replays an identical retry, from the MEMO_ID in its envelope', async () => {
      prisma.rows.push(legacyWithdraw(envelope('2', '5')));

      const replayed = await service.withdraw(
        consumer,
        { ...withdrawDto, memo: '5' },
        'legacy-key',
      );

      expect(replayed.id).toBe('op_legacy');
    });

    it.each<[string, string | undefined]>([
      ['a different memo', '6'],
      ['no memo', undefined],
    ])('still refuses a retry with %s', async (_label, memo) => {
      prisma.rows.push(legacyWithdraw(envelope('2', '5')));

      await expect(
        service.withdraw(consumer, { ...withdrawDto, memo }, 'legacy-key'),
      ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });
    });

    it('fails closed when its envelope cannot be read', async () => {
      // A null column is only "no memo" if the envelope says so. Without the
      // envelope nothing about the row can be vouched for.
      prisma.rows.push(legacyWithdraw('AAAA'));

      await expect(
        service.withdraw(consumer, withdrawDto, 'legacy-key'),
      ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });
    });
  });

  it('replays a one-sided deposit after the reserves have moved', async () => {
    // The side the caller left out was derived from the pool price. A retry of
    // the same request must not become a 409 because that price changed.
    const first = await service.deposit(consumer, depositDto, 'one-sided');
    stellar.fetchPool.mockResolvedValue({
      id: POOL_ID,
      paging_token: '1',
      fee_bp: 30,
      total_trustlines: '2',
      total_shares: '100',
      reserves: [
        { asset: 'native', amount: '3000' },
        { asset: `USDC:${USDC_ISSUER}`, amount: '200' },
      ],
    });

    const second = await service.deposit(consumer, depositDto, 'one-sided');

    expect(second.id).toBe(first.id);
  });

  it('treats the pair given in the other order as the same deposit', async () => {
    const first = await service.deposit(consumer, depositDto, 'pair-key');

    const second = await service.deposit(
      consumer,
      {
        source: SOURCE,
        assetACode: 'USDC',
        assetAIssuer: USDC_ISSUER,
        maxAmountA: '100',
        maxAmountB: '1000',
        slippageBps: 0,
      },
      'pair-key',
    );

    expect(second.id).toBe(first.id);
  });
});

describe('LiquidityPoolsService.withdraw in-flight guard', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: LiquidityPoolsService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = { get: () => stellarConfig() } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, events);
    ({ service } = makeService(config, prisma, webhooks, stellar));
  });

  /**
   * An in-flight withdrawal the account may already have put on-chain: its
   * envelope carries sequence 1, and the mocked Horizon account is at 1.
   */
  function inflightWithdraw(overrides: Record<string, unknown> = {}) {
    return depositRow({
      id: 'op_inflight',
      kind: 'WITHDRAW',
      status: 'PENDING',
      shares: '50',
      xdr: envelope('1'),
      ...overrides,
    });
  }

  /** Every anonymous wallet arrives as this one consumer (local id `c2`). */
  const publicKey: GatewayConsumer = {
    ...consumer,
    username: 'cosmos_public',
    role: 'public',
  };

  it('does not let a withdrawal nobody can have signed yet block the account', async () => {
    // On the shared public key the guard was a denial of service: anyone could
    // post a dust withdrawal naming a stranger's account and hand every wallet
    // user a 409 for that position, one timeout window after another. That row
    // sits at the account's next sequence number, so it cannot be on-chain.
    prisma.rows.push(
      inflightWithdraw({
        consumerId: 'c2',
        shares: '0.0000001',
        xdr: envelope('2'),
      }),
    );

    const op = await service.withdraw(publicKey, withdrawDto);

    // Nothing is re-opened: the new withdrawal takes that same sequence number,
    // so at most one of the two can ever settle against the cost basis.
    const built = TransactionBuilder.fromXDR(op.xdr, Networks.TESTNET) as {
      sequence?: string;
    };
    expect(built.sequence).toBe('2');
  });

  it("still blocks once the account has used the in-flight withdrawal's sequence number", async () => {
    // It may be on-chain with its shares burned while its row is still in
    // flight — the double read of the cost basis the guard exists to prevent.
    prisma.rows.push(inflightWithdraw({ consumerId: 'c2' }));

    const err = await service.withdraw(publicKey, withdrawDto).catch((e) => e);

    expect((err as ApiError).code).toBe(ApiErrorCode.OperationInFlight);
  });

  it('fails closed on an in-flight envelope it cannot read', async () => {
    prisma.rows.push(inflightWithdraw({ xdr: 'AAAA' }));

    const err = await service.withdraw(consumer, withdrawDto).catch((e) => e);

    expect((err as ApiError).code).toBe(ApiErrorCode.OperationInFlight);
  });

  it('rejects a second withdraw while one is in flight for the same position', async () => {
    // Both would read the same cost basis and each charge commission on the
    // whole unrealized gain.
    prisma.rows.push(inflightWithdraw());

    const err = await service.withdraw(consumer, withdrawDto).catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(HttpStatus.CONFLICT);
    expect((err as ApiError).code).toBe(ApiErrorCode.OperationInFlight);
  });

  it('discloses nothing about the blocking operation', async () => {
    prisma.rows.push(inflightWithdraw());

    const err = await service.withdraw(consumer, withdrawDto).catch((e) => e);

    expect((err as ApiError).code).toBe(ApiErrorCode.OperationInFlight);
    // Not its id, not its owner.
    expect((err as ApiError).message).not.toContain('op_inflight');
  });

  it("does not let one organization block a stranger's account", async () => {
    // The guard used to be account-wide, so anyone holding `liquidity:write`
    // could post a dust withdrawal naming a stranger's public Stellar address
    // and freeze that account's withdrawals for a full transaction-timeout
    // window — repeatable indefinitely. `source` is public and nothing requires
    // the caller to control it, so this needed no access to the victim at all.
    prisma.rows.push(inflightWithdraw({ consumerId: 'c2' }));

    const op = await service.withdraw(consumer, withdrawDto);

    expect(op.kind).toBe('WITHDRAW');
  });

  it('still blocks a second key of the same user', async () => {
    // Scoping to the consumer does not weaken the guard: a Consumer row is keyed
    // on the APISIX username (cosmos_<userId>), not on the credential, so every
    // API key one user holds resolves to the same consumer.
    prisma.rows.push(inflightWithdraw({ consumerId: 'c1' }));

    const err = await service
      .withdraw({ ...consumer, credentialId: 'a-different-key' }, withdrawDto)
      .catch((e) => e);

    expect((err as ApiError).code).toBe(ApiErrorCode.OperationInFlight);
  });

  it('ignores an expired in-flight withdraw', async () => {
    prisma.rows.push(
      inflightWithdraw({ expiresAt: new Date(Date.now() - 60_000) }),
    );

    const op = await service.withdraw(consumer, withdrawDto);
    expect(op.kind).toBe('WITHDRAW');
  });

  it('ignores a settled withdraw and an in-flight deposit', async () => {
    prisma.rows.push(
      inflightWithdraw({ id: 'op_done', status: 'SUCCEEDED' }),
      depositRow({ id: 'op_dep', status: 'PENDING' }),
    );

    const op = await service.withdraw(consumer, withdrawDto);
    expect(op.kind).toBe('WITHDRAW');
  });
});

describe('LiquidityPoolsService cost basis is platform-wide', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: LiquidityPoolsService;
  let costBasis: LpCostBasisService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = { get: () => stellarConfig() } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, events);
    ({ service, basis: costBasis } = makeService(
      config,
      prisma,
      webhooks,
      stellar,
    ));
  });

  it('charges commission on a withdraw made under a different organization', async () => {
    // The evasion this closes: deposit under org A, register a second free org,
    // withdraw the same Stellar account's shares under org B. The basis lookup
    // was scoped by consumerId, found nothing, and taxed the whole gain at zero.
    prisma.rows.push(
      depositRow({
        consumerId: 'c1',
        status: 'SUCCEEDED',
        sharesReceived: '100',
        settledAmountA: '1000',
        settledAmountB: '100',
      }),
    );

    const op = await service.withdraw(otherConsumer, withdrawDto);

    expect(op.feeAmountA).toBe('5');
    expect(op.feeAmountB).toBe('0.5');
    expect(op.feeWallet).toBe(FEE_WALLET);
  });

  it('does not credit basis earned on another network', async () => {
    // Testnet is free; without the network in the key, a testnet deposit would
    // mint cost basis against a public-network withdrawal.
    prisma.rows.push(
      depositRow({
        network: 'public',
        status: 'SUCCEEDED',
        sharesReceived: '100',
        settledAmountA: '1000',
        settledAmountB: '100',
      }),
    );

    const basis = await costBasis.costBasis(SOURCE, POOL_ID, 'testnet');
    expect(basis.depositedShares).toBe(0n);
    expect(basis.costA).toBe(0n);
  });

  it('still scopes the operations listing to the calling consumer', async () => {
    // The widened lookup changes fee arithmetic only: another tenant's rows
    // must stay out of every response.
    prisma.rows.push(
      depositRow({
        consumerId: 'c1',
        status: 'SUCCEEDED',
        sharesReceived: '100',
        settledAmountA: '1000',
        settledAmountB: '100',
      }),
    );

    const mine = await service.findAllOperations(consumer, {
      take: 20,
      skip: 0,
    });
    const theirs = await service.findAllOperations(otherConsumer, {
      take: 20,
      skip: 0,
    });

    expect(mine.data).toHaveLength(1);
    expect(mine.total).toBe(1);
    expect(theirs.data).toHaveLength(0);
    expect(theirs.total).toBe(0);
  });
});

describe('SettlementObserverService duplicate txHash (liquidity pools)', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: LiquidityPoolsService;
  let costBasis: LpCostBasisService;
  let observer: SettlementObserverService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = {
      get: (key?: string) =>
        key === 'observer'
          ? { enabled: false, intervalMs: 15_000, batchSize: 50 }
          : stellarConfig(),
    } as any;
    const webhooks = new WebhookTerminalEmitter(prisma, events);
    ({ service, basis: costBasis } = makeService(
      config,
      prisma,
      webhooks,
      stellar,
    ));
    observer = new SettlementObserverService(
      config,
      prisma,
      stellar as any,
      service,
      {} as any,
      costBasis,
      // No lock: these tests drive `reconcile` directly.
      {} as any,
    );
  });

  it('two PENDING operations sharing one txHash emit a single LIQUIDITY_SUCCEEDED', async () => {
    const a = depositRow({ id: 'lp_a', status: 'PENDING', txHash: TX_HASH });
    const b = depositRow({ id: 'lp_b', status: 'PENDING', txHash: TX_HASH });
    prisma.rows.push(a, b);
    stellar.txCall.mockResolvedValue({ successful: true });

    await (observer as any).reconcile('liquidity', 50);

    expect(a.status).toBe('SUCCEEDED');
    expect(b.status).toBe('SUCCEEDED');
    expect(terminalEmits(events, 'LIQUIDITY_SUCCEEDED')).toHaveLength(1);
    // One Horizon lookup for the shared hash, not one per row.
    expect(stellar.txCall).toHaveBeenCalledTimes(1);
  });

  it('captures the cost basis once for one on-chain deposit', async () => {
    // Capturing it on every duplicate would count the same shares twice and
    // start taxing shares acquired outside Cosmos Pay.
    const a = depositRow({ id: 'lp_a', status: 'PENDING', txHash: TX_HASH });
    const b = depositRow({ id: 'lp_b', status: 'PENDING', txHash: TX_HASH });
    prisma.rows.push(a, b);
    stellar.txCall.mockResolvedValue({ successful: true });

    await (observer as any).reconcile('liquidity', 50);

    expect(a.sharesReceived).toBe('100');
    expect(b.sharesReceived).toBeNull();
    const basis = await costBasis.costBasis(SOURCE, POOL_ID, 'testnet');
    expect(basis.depositedShares).toBe(toStroops('100'));
  });

  it('emits a single LIQUIDITY_FAILED for a shared failing hash', async () => {
    const a = depositRow({ id: 'lp_a', status: 'SUBMITTED', txHash: TX_HASH });
    const b = depositRow({ id: 'lp_b', status: 'SUBMITTED', txHash: TX_HASH });
    prisma.rows.push(a, b);
    stellar.txCall.mockResolvedValue({ successful: false });

    await (observer as any).reconcile('liquidity', 50);

    expect(a.status).toBe('FAILED');
    expect(b.status).toBe('FAILED');
    expect(terminalEmits(events, 'LIQUIDITY_FAILED')).toHaveLength(1);
    expect(stellar.txCall).toHaveBeenCalledTimes(1);
  });
});

/**
 * The commission rule is shared with swaps via `resolvePlanCommissionBps`.
 * Before that extraction the two modules had separate private copies and they
 * had drifted: swaps failed closed when the gateway stopped forwarding the plan
 * rate, while liquidity pools silently repriced every organization at
 * STELLAR_SWAP_FEE_BPS. These pin the pools side of the shared rule.
 */
describe('LiquidityPoolsService platform commission fail-closed', () => {
  /** The gateway did not forward the plan rate. */
  const noPlanRate: GatewayConsumer = { ...consumer, planSwapFeeBps: null };

  function make(nodeEnv: string, swapOverrides: Record<string, unknown> = {}) {
    const prisma = createPrisma();
    const stellar = makeStellar();
    const events = { emit: jest.fn() } as any;
    const base = stellarConfig();
    const config = {
      get: (key?: string) =>
        key === 'nodeEnv'
          ? nodeEnv
          : key === 'apisix'
            ? { swapFeeBpsHeader: 'x-plan-swap-fee-bps' }
            : { ...base, swap: { ...base.swap, ...swapOverrides } },
    } as any;
    const { service } = makeService(
      config,
      prisma,
      new WebhookTerminalEmitter(prisma, events),
      stellar,
    );
    return { service, prisma };
  }

  it('refuses to price a withdraw in production when the header is missing', async () => {
    const { service } = make('production');

    const err = await service.withdraw(noPlanRate, withdrawDto).catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect((err as ApiError).code).toBe(ApiErrorCode.Misconfigured);
    // The operator has to be told *which* header the gateway stopped sending.
    expect((err as ApiError).message).toMatch(/x-plan-swap-fee-bps/i);
  });

  it('never silently reprices at STELLAR_SWAP_FEE_BPS in production', async () => {
    // The dangerous outcome is not an error — it is a successful withdraw
    // billed at the platform default instead of the organization's plan rate.
    // This is exactly what the pools copy used to do.
    const { service, prisma } = make('production', { feeBps: 999 });

    await expect(service.withdraw(noPlanRate, withdrawDto)).rejects.toThrow(
      ApiError,
    );
    expect(prisma.rows).toHaveLength(0);
  });

  it('still falls back to the configured default outside production', async () => {
    const { service } = make('development', { feeBps: 50 });

    const op = await service.withdraw(noPlanRate, withdrawDto);

    expect(op.kind).toBe('WITHDRAW');
  });
});

// LiquidityPoolsService.positions moved with its code to
// liquidity-pool-reader.service.spec.ts.
