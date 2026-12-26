import { StellarAccountLoader } from '@/stellar/account-loader.service';
import { PublicRecordTokens } from '@/common/public-record-token';
import { SignedTransactionRelay } from '@/stellar/signed-transaction-relay.service';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { HttpStatus } from '@nestjs/common';
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { EventEmitter2 } from 'eventemitter2';
import { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { SettlementObserverService } from '@/observer/settlement-observer.service';
import { SETTLEMENT_MAX_RESUBMITS } from '@/stellar/stellar.constants';
import {
  WEBHOOK_EVENT,
  terminalEventDedupKey,
} from '@/webhooks/webhook-events';
import { WebhookTerminalEmitter } from '@/webhooks/webhook-terminal-emitter.service';
import { SWAP_PUBLIC_SELECT, SwapsService } from '@/swaps/swaps.service';

/** Record tokens as the app wires them; no consumer here is the shared public key. */
const recordTokens = new PublicRecordTokens({
  get: () => ({
    publicConsumer: 'cosmos_public',
    gatewaySecret: 'spec-gateway-secret-spec-gateway-secret',
  }),
} as never);

jest.mock('qrcode', () => ({
  __esModule: true,
  default: {
    toDataURL: jest.fn().mockResolvedValue('data:image/png;base64,qq'),
  },
}));

const TX_HASH = 'ab'.repeat(32);
const SOURCE = Keypair.random().publicKey();
const FEE_WALLET = Keypair.random().publicKey();
const DEST_ISSUER = Keypair.random().publicKey();

const consumer: GatewayConsumer = {
  username: 'cosmos_u1',
  credentialId: 'cred_1',
  environment: 'dev',
  role: 'user',
  permissions: ['swaps:write'],
  organizationId: 'org_1',
  plan: 'pro',
  planSwapFeeBps: 50,
};

function horizonReject(codes: { transaction?: string; operations?: string[] }) {
  const err: any = new Error('Horizon rejected the transaction');
  err.response = { data: { extras: { result_codes: codes } } };
  return err;
}

function applyUpdateData(row: any, data: any): void {
  const next = { ...data };
  if (next.settlementEpoch?.increment != null) {
    row.settlementEpoch =
      (row.settlementEpoch ?? 0) + next.settlementEpoch.increment;
    delete next.settlementEpoch;
  }
  Object.assign(row, next);
}

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (typeof where.id === 'string' && where.id !== row.id) return false;
  // The observer re-reads the rows its ranking query dealt with `id: { in }`.
  if (where.id?.in && !where.id.in.includes(row.id)) return false;
  if (where.consumerId && where.consumerId !== row.consumerId) return false;
  if (where.source && where.source !== row.source) return false;
  if (where.network && where.network !== row.network) return false;
  if (where.status !== undefined) {
    if (typeof where.status === 'string') {
      if (row.status !== where.status) return false;
    } else if (where.status.in && !where.status.in.includes(row.status)) {
      return false;
    }
  }
  // The resubmit cap rides in markSubmitted's compare-and-swap.
  if (
    where.settlementEpoch?.lt !== undefined &&
    !((row.settlementEpoch ?? 0) < where.settlementEpoch.lt)
  ) {
    return false;
  }
  if (where.consumer?.apisixUsername) {
    if (row.consumer?.apisixUsername !== where.consumer.apisixUsername) {
      return false;
    }
  }
  return true;
}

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

function createPrisma(seed: any[] = []) {
  const rows = seed.map((r) => ({ ...r }));
  const prisma: any = {
    rows,
    consumer: {
      upsert: jest.fn(async ({ where, create }: any) => ({
        id: 'c1',
        apisixUsername: where.apisixUsername,
        ...create,
      })),
    },
    swap: {
      findMany: jest.fn(async ({ where, include }: any) =>
        rows
          .filter((r) => matchesWhere(r, where))
          .map((r) => {
            const copy = { ...r };
            if (include?.consumer) copy.consumer = r.consumer;
            return copy;
          }),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = rows.find((r) => matchesWhere(r, where));
        return row ? { ...row } : null;
      }),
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
        const row = {
          id: `swap_${rows.length + 1}`,
          settlementEpoch: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        rows.push(row);
        return { ...row };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const matched = rows.filter((r) => matchesWhere(r, where));
        for (const row of matched) applyUpdateData(row, data);
        return { count: matched.length };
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
    // The emitter claims the dedup row and persists deliveries in one
    // interactive transaction; the fake just runs the callback against itself.
    $transaction: jest.fn(async (fn: any) =>
      typeof fn === 'function' ? fn(prisma) : Promise.all(fn),
    ),
  };
  return prisma;
}

/**
 * These tests exercise the terminal-event *claim*, not delivery fan-out, so the
 * dispatcher is stubbed to persist nothing — an empty (but non-null) delivery
 * list still authorizes the bus emit.
 */
function makeEmitter(prisma: any, events: EventEmitter2) {
  const dispatcher = { persistDeliveries: jest.fn().mockResolvedValue([]) };
  return new WebhookTerminalEmitter(prisma, events, dispatcher as any);
}

function stellarConfig(swapOverrides: Record<string, unknown> = {}) {
  return {
    network: 'testnet',
    baseFee: '100',
    timeoutSeconds: 300,
    swap: {
      feeWallet: FEE_WALLET,
      feeBps: 50,
      slippageBps: 50,
      maxSlippageBps: 500,
      singleInflight: false,
      ...swapOverrides,
    },
    horizon: { public: 'https://h', testnet: 'https://h' },
  };
}

/**
 * The service reads `nodeEnv` and `apisix` alongside `stellar`, so the mock has
 * to answer per key rather than returning the Stellar block for everything —
 * `resolveSwapFeeBps` branches on `nodeEnv === 'production'`.
 */
function makeConfig(
  swapOverrides: Record<string, unknown> = {},
  nodeEnv = 'test',
) {
  return {
    get: (key?: string) => {
      if (key === 'observer') {
        return { enabled: false, intervalMs: 15_000, batchSize: 50 };
      }
      if (key === 'nodeEnv') return nodeEnv;
      if (key === 'apisix') return { swapFeeBpsHeader: 'x-plan-swap-fee-bps' };
      return stellarConfig(swapOverrides);
    },
  } as any;
}

/** Lumens plus a USDC trustline: an account that can receive the swap as is. */
const TRUSTING_BALANCES = [
  { asset_type: 'native', balance: '10000' },
  {
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: DEST_ISSUER,
    balance: '0',
  },
];

/**
 * A fake Horizon. Every account it loads holds `TRUSTING_BALANCES` unless
 * `accounts` names its own balances and account fields (subentries,
 * sponsorships) for that address.
 */
function makeStellar(
  accounts: Record<
    string,
    { balances: unknown[]; fields?: Record<string, number> }
  > = {},
) {
  const submitTransaction = jest.fn().mockResolvedValue({ hash: TX_HASH });
  const txCall = jest.fn().mockResolvedValue({ successful: true });
  const strictSendPaths = jest.fn().mockReturnValue({
    call: jest.fn().mockResolvedValue({
      records: [{ destination_amount: '9.5', path: [] }],
    }),
  });
  const loadAccount = jest
    .fn()
    .mockImplementation(async (address: string = SOURCE) => {
      // Fresh Account each call so sequence stays at Horizon's view (N), not N+k
      // after a prior TransactionBuilder mutation: the txHash-collision tests
      // need that.
      const account: any = new Account(address, '1');
      Object.assign(account, accounts[address]?.fields ?? {});
      account.balances = accounts[address]?.balances ?? TRUSTING_BALANCES;
      return account;
    });
  return {
    passphrase: jest.fn().mockReturnValue('Test SDF Network ; September 2015'),
    server: jest.fn().mockReturnValue({
      submitTransaction,
      transactions: () => ({ transaction: () => ({ call: txCall }) }),
      loadAccount,
      strictSendPaths,
    }),
    submitTransaction,
    txCall,
    strictSendPaths,
    loadAccount,
  };
}

function swapRow(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'swap_1',
    consumerId: 'c1',
    status: 'PENDING',
    network: 'testnet',
    source: SOURCE,
    destination: SOURCE,
    sendAsset: 'native',
    sendAssetIssuer: null,
    sendAmount: '10',
    feeAmount: '0',
    feeBps: 0,
    swapAmount: '10',
    destAsset: 'USDC',
    destAssetIssuer: DEST_ISSUER,
    destEstimated: '9',
    destMin: '8.9',
    slippageBps: 50,
    path: [],
    memo: null,
    idempotencyKey: null,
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

function terminalEmits(events: EventEmitter2, type: string) {
  return (events.emit as unknown as jest.Mock).mock.calls.filter(
    ([name, payload]) => name === WEBHOOK_EVENT && payload.type === type,
  );
}

describe('SwapsService responses carry only the public projection', () => {
  function build() {
    const prisma = createPrisma();
    const stellar = makeStellar();
    const service = new SwapsService(
      makeConfig(),
      prisma,
      makeEmitter(prisma, { emit: jest.fn() } as any),
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
    return { service, prisma };
  }

  it('answers a single swap without its internal columns', async () => {
    const { service, prisma } = build();
    prisma.swap.findFirst.mockResolvedValueOnce(
      swapRow({
        settlementEpoch: 2,
        lastCheckedAt: new Date(),
        notFoundStreak: 1,
      }),
    );

    const view = await service.findOne(consumer, 'swap_1');

    expect(Object.keys(view).sort()).toEqual(
      [
        ...Object.keys(SWAP_PUBLIC_SELECT),
        'qr',
        'commissionMemo',
        'trustline',
      ].sort(),
    );
    for (const internal of [
      'consumerId',
      'consumer',
      'settlementEpoch',
      'lastCheckedAt',
      'notFoundStreak',
    ]) {
      expect(view).not.toHaveProperty(internal);
    }
  });

  it('lists through the public select', async () => {
    const { service, prisma } = build();
    prisma.swap.count = jest.fn().mockResolvedValue(0);

    await service.findAll(consumer, { take: 20, skip: 0 });

    expect(prisma.swap.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: SWAP_PUBLIC_SELECT }),
    );
  });

  it('lists only the swaps of the network the key targets, in the page and the total', async () => {
    const { service, prisma } = build();
    prisma.swap.count = jest.fn().mockResolvedValue(0);

    await service.findAll(consumer, { take: 20, skip: 0 });
    await service.findAll(
      { ...consumer, environment: 'prod' },
      { take: 20, skip: 0 },
    );

    const pages = prisma.swap.findMany.mock.calls.map(
      ([arg]: [{ where: { network: string } }]) => arg.where.network,
    );
    const totals = prisma.swap.count.mock.calls.map(
      ([arg]: [{ where: { network: string } }]) => arg.where.network,
    );
    expect(pages).toEqual(['testnet', 'public']);
    expect(totals).toEqual(pages);
  });
});

/**
 * One swap by its id is reached only through the network the key targets, as the
 * list is. The fake table answers a `where` the way Postgres would (every field it
 * names must match), so a lookup that leaves the network out finds the other
 * network's row, and these tests fail, exactly as the real query did.
 */
describe('SwapsService: one swap by its id, on the key network only', () => {
  const MAINNET_ID = 'swap_mainnet';
  const sandboxKey = consumer;
  const productionKey: GatewayConsumer = { ...consumer, environment: 'prod' };

  function build() {
    const prisma = createPrisma([
      swapRow({ id: MAINNET_ID, network: 'public', status: 'PENDING' }),
    ]);
    const stellar = makeStellar();
    const service = new SwapsService(
      makeConfig(),
      prisma,
      makeEmitter(prisma, { emit: jest.fn() } as any),
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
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
    await service.findOne(productionKey, MAINNET_ID);
    expect(prisma.swap.findFirst.mock.calls[0][0].where).toEqual({
      id: MAINNET_ID,
      consumer: { apisixUsername: consumer.username },
      network: 'public',
    });
  });

  it("answers a sandbox key the 404 of a missing swap for the account's mainnet swap, and relays nothing", async () => {
    const { service, prisma, stellar } = build();

    await expectNotFound(service.findOne(sandboxKey, MAINNET_ID));
    await expectNotFound(service.submit(sandboxKey, MAINNET_ID, 'AAAA'));

    expect(stellar.submitTransaction).not.toHaveBeenCalled();
    expect(prisma.rows[0].status).toBe('PENDING');
  });

  it('still serves the production key that owns it', async () => {
    const { service } = build();
    await expect(
      service.findOne(productionKey, MAINNET_ID),
    ).resolves.toMatchObject({ id: MAINNET_ID, network: 'public' });
  });
});

describe('SwapsService.submit vs observer (issue #29 double terminal event)', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: SwapsService;
  let observer: SettlementObserverService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = makeConfig();
    const webhooks = makeEmitter(prisma, events);
    service = new SwapsService(
      config,
      prisma,
      webhooks,
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
    observer = new SettlementObserverService(
      config,
      prisma,
      stellar as any,
      {} as any,
      service,
      // No cost basis and no lock: these tests drive `reconcile` directly.
      {} as any,
      {} as any,
    );
    // The envelope the stored swap was built from, signed: its hash matches and
    // it carries a signature, which is all the relay checks before the status.
    jest.spyOn(TransactionBuilder, 'fromXDR').mockReturnValue({
      hash: () => Buffer.from(TX_HASH, 'hex'),
      signatures: [{}],
      // What the view reads the added trustline from: nothing to add here.
      operations: [],
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('observer and submit in parallel emit SWAP_SUCCEEDED once (used to emit twice)', async () => {
    const row = swapRow({ status: 'PENDING' });
    prisma.rows.push(row);
    stellar.txCall.mockResolvedValue({ successful: true });
    stellar.submitTransaction.mockResolvedValue({ hash: TX_HASH });

    await Promise.all([
      service.submit(consumer, row.id, 'signed-xdr'),
      (observer as any).reconcile('swaps', 50),
    ]);

    expect(row.status).toBe('SUCCEEDED');
    expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);
  });

  it('does not emit SWAP_FAILED when the observer already won SUCCEEDED during submit', async () => {
    const row = swapRow({ status: 'PENDING' });
    prisma.rows.push(row);

    stellar.submitTransaction.mockImplementation(async () => {
      stellar.txCall.mockResolvedValue({ successful: true });
      await (observer as any).reconcile('swaps', 50);
      throw horizonReject({ transaction: 'tx_already_included' });
    });

    const outcome = await service.submit(consumer, row.id, 'signed-xdr');

    expect(outcome.status).toBe('SUCCEEDED');
    expect(row.status).toBe('SUCCEEDED');
    expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);
    expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(0);
  });

  it('finalizeFailed is a no-op on SUCCEEDED and never emits SWAP_FAILED', async () => {
    const row = swapRow({ status: 'SUCCEEDED' });
    prisma.rows.push(row);

    const result = await service.finalizeFailed(row.id, consumer.username);

    expect(result.applied).toBe(false);
    expect(result.swap.status).toBe('SUCCEEDED');
    expect(row.status).toBe('SUCCEEDED');
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('two concurrent finalizeSucceeded calls emit SWAP_SUCCEEDED once', async () => {
    const row = swapRow({ status: 'PENDING' });
    prisma.rows.push(row);

    const [a, b] = await Promise.all([
      service.finalizeSucceeded(row.id, consumer.username, TX_HASH),
      service.finalizeSucceeded(row.id, consumer.username, TX_HASH),
    ]);

    expect([a.applied, b.applied].filter(Boolean)).toHaveLength(1);
    expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);
  });

  it('emits SWAP_FAILED again after a valid resubmit from FAILED', async () => {
    const row = swapRow({ status: 'PENDING' });
    prisma.rows.push(row);

    await service.finalizeFailed(row.id, consumer.username);
    expect(row.status).toBe('FAILED');
    expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(1);

    // A bad signature is decided after the sequence check, so with the ledger
    // agreeing the transaction is not there, it is a rejection proper.
    stellar.submitTransaction.mockRejectedValue(
      horizonReject({ transaction: 'tx_bad_auth' }),
    );
    stellar.txCall.mockRejectedValue({ response: { status: 404 } });
    const outcome = await service.submit(consumer, row.id, 'signed-xdr');

    expect(outcome.status).toBe('FAILED');
    expect(row.status).toBe('FAILED');
    expect(row.settlementEpoch).toBe(1);
    expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(2);
  });

  it('stops re-sending a rejected swap once the resubmit cap is reached', async () => {
    // Every rejected resubmit used to cost a Horizon submission and mint a new
    // SWAP_FAILED event (the epoch is in its dedup key), with no end.
    const row = swapRow({ status: 'PENDING' });
    prisma.rows.push(row);
    stellar.submitTransaction.mockRejectedValue(
      horizonReject({ transaction: 'tx_bad_auth' }),
    );
    stellar.txCall.mockRejectedValue({ response: { status: 404 } });

    for (let attempt = 0; attempt <= SETTLEMENT_MAX_RESUBMITS; attempt++) {
      const outcome = await service.submit(consumer, row.id, 'signed-xdr');
      expect(outcome.status).toBe('FAILED');
    }
    await expect(
      service.submit(consumer, row.id, 'signed-xdr'),
    ).rejects.toMatchObject({ code: ApiErrorCode.InvalidStateTransition });

    expect(stellar.submitTransaction).toHaveBeenCalledTimes(
      SETTLEMENT_MAX_RESUBMITS + 1,
    );
    expect(row.settlementEpoch).toBe(SETTLEMENT_MAX_RESUBMITS);
    expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(
      SETTLEMENT_MAX_RESUBMITS + 1,
    );
  });

  it('does not let a resubmit that read the row below the cap bump it past', async () => {
    // Concurrent resubmits all read `epoch < cap` before any of them writes, so
    // only the compare-and-swap can stop the ones that lose the race.
    const row = swapRow({
      status: 'FAILED',
      settlementEpoch: SETTLEMENT_MAX_RESUBMITS,
    });
    prisma.rows.push(row);
    prisma.swap.findFirst.mockResolvedValueOnce({
      ...row,
      settlementEpoch: SETTLEMENT_MAX_RESUBMITS - 1,
    });

    await expect(
      service.submit(consumer, row.id, 'signed-xdr'),
    ).rejects.toMatchObject({ code: ApiErrorCode.InvalidStateTransition });

    expect(row.status).toBe('FAILED');
    expect(row.settlementEpoch).toBe(SETTLEMENT_MAX_RESUBMITS);
    expect(stellar.submitTransaction).not.toHaveBeenCalled();
  });

  describe('a rejected broadcast is checked against the ledger first', () => {
    // The wallet can broadcast the envelope itself through the SEP-7 link, so
    // by the time the merchant's submit reaches the relay the transaction may
    // already be on-chain, and the re-submission comes back `tx_bad_seq`.
    // Recording that FAILED was permanent: the observer swept only in-flight
    // rows and never looked at the row again.

    it('settles SUCCEEDED, once, when the wallet already broadcast it (tx_bad_seq)', async () => {
      const row = swapRow({ status: 'PENDING' });
      prisma.rows.push(row);
      stellar.submitTransaction.mockRejectedValue(
        horizonReject({ transaction: 'tx_bad_seq' }),
      );
      stellar.txCall.mockResolvedValue({ successful: true });

      const outcome = await service.submit(consumer, row.id, 'signed-xdr');

      expect(outcome).toMatchObject({
        submitted: true,
        status: 'SUCCEEDED',
        txHash: TX_HASH,
      });
      expect(row.status).toBe('SUCCEEDED');
      expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(0);
      expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);

      // The observer's next tick, in-flight sweep and FAILED re-check alike,
      // announces nothing more.
      await (observer as any).reconcile('swaps', 50);
      await (observer as any).heal('swaps');
      expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);
    });

    it('records FAILED when the ledger shows the transaction failed on-chain', async () => {
      const row = swapRow({ status: 'PENDING' });
      prisma.rows.push(row);
      stellar.submitTransaction.mockRejectedValue(
        horizonReject({
          transaction: 'tx_failed',
          operations: ['op_under_dest_min'],
        }),
      );
      stellar.txCall.mockResolvedValue({ successful: false });

      const outcome = await service.submit(consumer, row.id, 'signed-xdr');

      expect(outcome).toMatchObject({ submitted: false, status: 'FAILED' });
      expect(row.status).toBe('FAILED');
      expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(1);
    });

    it('leaves it SUBMITTED on op_underfunded while Horizon answers 404, for the observer to settle', async () => {
      // A failed application is on-chain by definition; a 404 a moment later
      // is Horizon not having ingested it, not proof it is absent.
      const row = swapRow({ status: 'PENDING' });
      prisma.rows.push(row);
      stellar.submitTransaction.mockRejectedValue(
        horizonReject({
          transaction: 'tx_failed',
          operations: ['op_underfunded'],
        }),
      );
      stellar.txCall.mockRejectedValue({ response: { status: 404 } });

      const outcome = await service.submit(consumer, row.id, 'signed-xdr');

      expect(outcome).toMatchObject({
        submitted: false,
        status: 'SUBMITTED',
        resultCodes: ['tx_failed', 'op_underfunded'],
      });
      expect(outcome.swap.status).toBe('SUBMITTED');
      expect(row.status).toBe('SUBMITTED');
      expect(row.settlementEpoch).toBe(0);
      expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(0);

      // Once Horizon has it, the observer records the failure, once.
      stellar.txCall.mockResolvedValue({ successful: false });
      await (observer as any).reconcile('swaps', 50);
      expect(row.status).toBe('FAILED');
      expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(1);
    });

    it('leaves it SUBMITTED when the lookup itself fails', async () => {
      const row = swapRow({ status: 'PENDING' });
      prisma.rows.push(row);
      stellar.submitTransaction.mockRejectedValue(
        horizonReject({ transaction: 'tx_bad_auth' }),
      );
      stellar.txCall.mockRejectedValue({ response: { status: 503 } });

      const outcome = await service.submit(consumer, row.id, 'signed-xdr');

      expect(outcome).toMatchObject({ submitted: false, status: 'SUBMITTED' });
      expect(row.status).toBe('SUBMITTED');
      expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(0);
      expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(0);
    });
  });

  describe('the observer re-checks FAILED swaps', () => {
    it('heals a FAILED swap whose transaction is on-chain, announcing SUCCEEDED once', async () => {
      // Recorded FAILED by a relay that never asked the ledger.
      const row = swapRow({ status: 'PENDING' });
      prisma.rows.push(row);
      await service.finalizeFailed(row.id, consumer.username);
      expect(terminalEmits(events, 'SWAP_FAILED')).toHaveLength(1);
      stellar.txCall.mockResolvedValue({ successful: true });

      await (observer as any).heal('swaps');
      await (observer as any).heal('swaps');
      await (observer as any).reconcile('swaps', 50);

      expect(row.status).toBe('SUCCEEDED');
      expect(row.settlementEpoch).toBe(0);
      // Delivered, not swallowed: the correction keeps the attempt's epoch,
      // and the success key is one the failure never claimed.
      const [[, success]] = terminalEmits(events, 'SWAP_SUCCEEDED');
      expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);
      expect(success.data).toMatchObject({ id: row.id, status: 'SUCCEEDED' });
      const keys = prisma.webhookEmittedEvent.create.mock.calls.map(
        ([{ data }]: any) => data.dedupKey,
      );
      expect(keys).toEqual([
        terminalEventDedupKey('SWAP_FAILED', row.id, 0),
        terminalEventDedupKey('SWAP_SUCCEEDED', row.id, 0),
      ]);
    });

    it('leaves a FAILED swap alone when the ledger agrees or cannot say', async () => {
      const failedOnChain = swapRow({
        id: 'swap_failed',
        status: 'FAILED',
        txHash: 'cd'.repeat(32),
      });
      const unknown = swapRow({
        id: 'swap_unknown',
        status: 'FAILED',
        txHash: 'ef'.repeat(32),
      });
      prisma.rows.push(failedOnChain, unknown);
      stellar.txCall
        .mockResolvedValueOnce({ successful: false })
        .mockRejectedValueOnce({ response: { status: 404 } });

      await (observer as any).heal('swaps');

      expect(failedOnChain.status).toBe('FAILED');
      expect(unknown.status).toBe('FAILED');
      expect(prisma.swap.updateMany).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  it('leaves a lapsed swap to the observer instead of broadcasting it', async () => {
    const row = swapRow({
      status: 'PENDING',
      expiresAt: new Date(Date.now() - 1_000),
    });
    prisma.rows.push(row);

    await expect(
      service.submit(consumer, row.id, 'signed-xdr'),
    ).rejects.toMatchObject({ code: ApiErrorCode.InvalidStateTransition });
    expect(stellar.submitTransaction).not.toHaveBeenCalled();
    expect(row.status).toBe('PENDING');
    expect(row.settlementEpoch).toBe(0);

    // Untouched, it is still the observer's to settle from the ledger: a 404
    // after its bounds closed expires it.
    stellar.txCall.mockRejectedValue({ response: { status: 404 } });
    await (observer as any).reconcile('swaps', 50);
    expect(row.status).toBe('EXPIRED');
  });
});

const createDto = {
  source: SOURCE,
  amount: '10',
  destAssetCode: 'USDC',
  destAssetIssuer: DEST_ISSUER,
};

describe('SwapsService.create idempotency (issue #17)', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: SwapsService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = makeConfig();
    const webhooks = makeEmitter(prisma, events);
    service = new SwapsService(
      config,
      prisma,
      webhooks,
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('two create() calls with the same Idempotency-Key hit prisma.swap.create once and return the same id', async () => {
    const first = await service.create(consumer, createDto, 'key-1');
    const second = await service.create(consumer, createDto, 'key-1');

    expect(prisma.swap.create).toHaveBeenCalledTimes(1);
    expect(second.id).toBe(first.id);
    expect(second.txHash).toBe(first.txHash);
    expect(prisma.rows).toHaveLength(1);
    // Only one SWAP_CREATED (second is a pure read).
    expect(terminalEmits(events, 'SWAP_CREATED')).toHaveLength(1);
  });

  it('translates an idempotency-key P2002 into the existing row (no P2002 to the client)', async () => {
    const existing = swapRow({
      id: 'swap_existing',
      idempotencyKey: 'race-key',
      txHash: 'cd'.repeat(32),
    });
    let idempotencyLookups = 0;
    prisma.swap.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.consumerId_idempotencyKey) {
        idempotencyLookups += 1;
        // First lookup misses (race window); after create fails, return winner.
        return idempotencyLookups === 1 ? null : { ...existing };
      }
      const row = prisma.rows.find((r: any) => r.id === where.id);
      return row ? { ...row } : null;
    });
    prisma.swap.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['consumerId', 'idempotencyKey'] },
    });

    const result = await service.create(consumer, createDto, 'race-key');

    expect(result.id).toBe('swap_existing');
    expect(result.txHash).toBe(existing.txHash);
  });

  it('recovers via Idempotency-Key even when Postgres reports the txHash target', async () => {
    // Same-key concurrent creates rebuild the same XDR → both unique indexes
    // can fire; Postgres may report only (network, txHash). Must still return
    // the existing swap, not 409.
    const existing = swapRow({
      id: 'swap_winner',
      idempotencyKey: 'same-key',
      txHash: 'ef'.repeat(32),
    });
    let idempotencyLookups = 0;
    prisma.swap.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.consumerId_idempotencyKey) {
        idempotencyLookups += 1;
        return idempotencyLookups === 1 ? null : { ...existing };
      }
      return null;
    });
    prisma.swap.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['network', 'txHash'] },
    });

    const result = await service.create(consumer, createDto, 'same-key');

    expect(result.id).toBe('swap_winner');
    expect(result.txHash).toBe(existing.txHash);
  });

  it('maps a (network, txHash) unique violation to a 409 idempotency_conflict', async () => {
    await service.create(consumer, createDto);
    expect(prisma.rows).toHaveLength(1);

    // Same frozen clock + same quote → identical XDR/hash → unique (network, txHash).
    await expect(service.create(consumer, createDto)).rejects.toMatchObject({
      code: ApiErrorCode.IdempotencyConflict,
    });
    await expect(service.create(consumer, createDto)).rejects.toThrow(
      /transaction hash/i,
    );
    expect(prisma.rows).toHaveLength(1);
  });

  it('refuses a replayed key whose request differs, and describes nothing it stored', async () => {
    // Under the shared public key every anonymous wallet is one consumer, so
    // these are two strangers: one pre-builds a swap from the victim's account
    // to their own, the other is the victim's wallet sending the same key.
    const attacker = Keypair.random().publicKey();
    const planted = await service.create(
      consumer,
      { ...createDto, destination: attacker },
      'guessable-key',
    );

    const err = await service
      .create(consumer, createDto, 'guessable-key')
      .catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).getStatus()).toBe(HttpStatus.CONFLICT);
    expect((err as ApiError).code).toBe(ApiErrorCode.IdempotencyConflict);
    for (const stored of [planted.id, planted.txHash, attacker, SOURCE]) {
      expect((err as ApiError).message).not.toContain(stored);
    }
    expect(prisma.swap.create).toHaveBeenCalledTimes(1);
    expect(terminalEmits(events, 'SWAP_CREATED')).toHaveLength(1);
  });

  it('replays when the retry spells out what the first request left to defaults', async () => {
    const first = await service.create(consumer, createDto, 'defaults-key');
    const second = await service.create(
      consumer,
      {
        ...createDto,
        sourceAssetCode: 'XLM',
        amount: '10.0000000',
        destination: SOURCE,
        slippageBps: 50,
      },
      'defaults-key',
    );

    expect(second.id).toBe(first.id);
    expect(prisma.swap.create).toHaveBeenCalledTimes(1);
  });

  it('refuses the winner of a same-key race when it was a different request', async () => {
    const winner = swapRow({
      id: 'swap_winner',
      idempotencyKey: 'race-key',
      txHash: 'cd'.repeat(32),
      destination: Keypair.random().publicKey(),
    });
    let idempotencyLookups = 0;
    prisma.swap.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.consumerId_idempotencyKey) {
        idempotencyLookups += 1;
        return idempotencyLookups === 1 ? null : { ...winner };
      }
      return null;
    });
    prisma.swap.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['consumerId', 'idempotencyKey'] },
    });

    await expect(
      service.create(consumer, createDto, 'race-key'),
    ).rejects.toMatchObject({ code: ApiErrorCode.IdempotencyConflict });
  });

  /** The service under test with STELLAR_SWAP_SINGLE_INFLIGHT on. */
  function singleInflightService() {
    return new SwapsService(
      makeConfig({ singleInflight: true }),
      prisma,
      makeEmitter(prisma, events),
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
  }

  it('returns 409 when STELLAR_SWAP_SINGLE_INFLIGHT blocks a source that may have settled', async () => {
    service = singleInflightService();

    await service.create(consumer, createDto, 'a');
    // The account consumed the first swap's sequence number: it may be on-chain
    // already, and the observer simply has not caught up.
    stellar.loadAccount.mockImplementation(async () => {
      const account: any = new Account(SOURCE, '2');
      account.balances = [
        { asset_type: 'native', balance: '10000' },
        {
          asset_type: 'credit_alphanum4',
          asset_code: 'USDC',
          asset_issuer: DEST_ISSUER,
          balance: '0',
        },
      ];
      return account;
    });

    await expect(
      service.create(consumer, createDto, 'b'),
    ).rejects.toMatchObject({ code: ApiErrorCode.OperationInFlight });
    await expect(service.create(consumer, createDto, 'b')).rejects.toThrow(
      /in-flight swap already exists/i,
    );
  });

  it('does not let an unsettleable row block the account it names', async () => {
    // The grief this guard used to hand out: `source` is a public address, so
    // anyone holding the shared public key could post a swap naming a stranger's
    // account and take the guard for the whole timeout window. That row keeps the
    // sequence number the next build takes, so it cannot have settled — and only
    // one of the two ever can.
    service = singleInflightService();

    // A different memo, so the two rows do not collide on `(network, txHash)`
    // — this is the in-flight guard under test, not the rebuild guard.
    await service.create(consumer, { ...createDto, memo: '7' }, 'a');

    await expect(
      service.create(consumer, createDto, 'b'),
    ).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('blocks when the in-flight row carries an envelope it cannot read', async () => {
    service = singleInflightService();

    await service.create(consumer, createDto, 'a');
    prisma.rows[0].xdr = 'not-an-envelope';

    await expect(
      service.create(consumer, createDto, 'b'),
    ).rejects.toMatchObject({ code: ApiErrorCode.OperationInFlight });
  });
});

describe('SettlementObserverService duplicate txHash (issue #17)', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let stellar: ReturnType<typeof makeStellar>;
  let events: EventEmitter2;
  let service: SwapsService;
  let observer: SettlementObserverService;

  beforeEach(() => {
    prisma = createPrisma();
    stellar = makeStellar();
    events = { emit: jest.fn() } as any;
    const config = makeConfig();
    const webhooks = makeEmitter(prisma, events);
    service = new SwapsService(
      config,
      prisma,
      webhooks,
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
    observer = new SettlementObserverService(
      config,
      prisma,
      stellar as any,
      {} as any,
      service,
      // No cost basis and no lock: these tests drive `reconcile` directly.
      {} as any,
      {} as any,
    );
  });

  it('two PENDING swaps with the same txHash emit a single SWAP_SUCCEEDED', async () => {
    const a = swapRow({ id: 'swap_a', status: 'PENDING', txHash: TX_HASH });
    const b = swapRow({ id: 'swap_b', status: 'PENDING', txHash: TX_HASH });
    prisma.rows.push(a, b);
    stellar.txCall.mockResolvedValue({ successful: true });

    await (observer as any).reconcile('swaps', 50);

    expect(a.status).toBe('SUCCEEDED');
    expect(b.status).toBe('SUCCEEDED');
    expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(1);
    // One Horizon lookup for the shared hash, not one per row.
    expect(stellar.txCall).toHaveBeenCalledTimes(1);
  });

  it('does not group the same hash across two networks', async () => {
    // A hash is unique per network, not globally — that is exactly what the
    // `@@unique([network, txHash])` constraint says. Grouping on the hash alone
    // put these two rows in one bucket and settled both from a single lookup
    // against whichever network sorted first, deciding a public swap's fate
    // from a testnet ledger.
    const test = swapRow({
      id: 'swap_testnet',
      status: 'PENDING',
      network: 'testnet',
      txHash: TX_HASH,
    });
    const live = swapRow({
      id: 'swap_public',
      status: 'PENDING',
      network: 'public',
      txHash: TX_HASH,
    });
    prisma.rows.push(test, live);
    stellar.txCall.mockResolvedValue({ successful: true });

    await (observer as any).reconcile('swaps', 50);

    // Each network is looked up on its own server, and each row gets its own
    // terminal event rather than one being settled as a phantom duplicate.
    expect(stellar.txCall).toHaveBeenCalledTimes(2);
    expect(stellar.server).toHaveBeenCalledWith('testnet');
    expect(stellar.server).toHaveBeenCalledWith('public');
    expect(terminalEmits(events, 'SWAP_SUCCEEDED')).toHaveLength(2);
  });
});
describe('SwapsService platform commission fail-closed (X-Plan-Swap-Fee-Bps)', () => {
  const quoteDto = {
    amount: '10',
    destAssetCode: 'USDC',
    destAssetIssuer: DEST_ISSUER,
  };

  /** The gateway did not forward the plan rate. */
  const noPlanRate: GatewayConsumer = { ...consumer, planSwapFeeBps: null };

  function make(nodeEnv: string, swapOverrides: Record<string, unknown> = {}) {
    const prisma = createPrisma();
    const stellar = makeStellar();
    const events = { emit: jest.fn() } as any;
    return new SwapsService(
      makeConfig(swapOverrides, nodeEnv),
      prisma,
      makeEmitter(prisma, events),
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
  }

  it('refuses to price a swap in production when the header is missing', async () => {
    const service = make('production');

    const err = await service
      .quote(noPlanRate, quoteDto)
      .then(() => null)
      .catch((e: unknown) => e as ApiError);

    expect(err).toBeInstanceOf(ApiError);
    expect(err!.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(err!.code).toBe(ApiErrorCode.Misconfigured);
    // The operator has to be told *which* header the gateway stopped sending.
    expect(err!.message).toMatch(/x-plan-swap-fee-bps/i);
  });

  it('never silently reprices at STELLAR_SWAP_FEE_BPS in production', async () => {
    // The dangerous outcome is not an error — it is a successful quote billed
    // at the platform default instead of the organization's plan rate.
    const service = make('production', { feeBps: 999 });
    await expect(service.quote(noPlanRate, quoteDto)).rejects.toThrow(ApiError);
  });

  it('uses the forwarded plan rate in production (no fallback involved)', async () => {
    const service = make('production', { feeBps: 999 });
    const quote = await service.quote(
      { ...consumer, planSwapFeeBps: 25 },
      quoteDto,
    );
    expect(quote.fee.bps).toBe(25);
  });

  it('still falls back to the configured default outside production', async () => {
    const service = make('development', { feeBps: 50 });
    const quote = await service.quote(noPlanRate, quoteDto);
    expect(quote.fee.bps).toBe(50);
  });

  it('falls back to a 0% fee outside production when no fee wallet is set', async () => {
    const service = make('development', { feeWallet: '', feeBps: 50 });
    const quote = await service.quote(noPlanRate, quoteDto);
    expect(quote.fee.bps).toBe(0);
  });
});

describe('SwapsService.create adds the trustline the source lacks', () => {
  const USDC = new Asset('USDC', DEST_ISSUER);
  /** Fails the test when a refusal was expected and the call succeeded. */
  const refused = (): never => {
    throw new Error('expected the request to be refused');
  };

  /** Lumens only: an account that has never trusted USDC. */
  const UNTRUSTING = [{ asset_type: 'native', balance: '10000' }];

  function make(
    accounts: Parameters<typeof makeStellar>[0] = {},
    swapOverrides: Record<string, unknown> = {},
  ) {
    const prisma = createPrisma();
    const stellar = makeStellar(accounts);
    const events = { emit: jest.fn() } as any;
    const service = new SwapsService(
      makeConfig(swapOverrides),
      prisma,
      makeEmitter(prisma, events),
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
    return { service, prisma, stellar };
  }

  /** The operations of a built envelope, decoded the way a wallet reads them. */
  function operationsOf(xdr: string) {
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction;
    return { tx, ops: tx.operations };
  }

  it('puts a changeTrust for the bought asset first, before the fee and the path payment', async () => {
    const { service } = make({ [SOURCE]: { balances: UNTRUSTING } });

    const view = await service.create(consumer, createDto);

    const { tx, ops } = operationsOf(view.xdr);
    expect(ops.map((op) => op.type)).toEqual([
      'changeTrust',
      'payment',
      'pathPaymentStrictSend',
    ]);
    const trust = ops[0] as Operation.ChangeTrust;
    // The source's own operation: the one signature it already gives covers it.
    expect(trust.source).toBeUndefined();
    expect(tx.source).toBe(SOURCE);
    expect((trust.line as Asset).equals(USDC)).toBe(true);
    const fee = ops[1] as Operation.Payment;
    expect(fee.destination).toBe(FEE_WALLET);
    expect(fee.amount).toBe('0.0500000');
    const swap = ops[2] as Operation.PathPaymentStrictSend;
    expect(swap.destination).toBe(SOURCE);
    expect(swap.destAsset.equals(USDC)).toBe(true);
    expect(swap.sendAmount).toBe('9.9500000');
    // The fee is per operation, so the trustline costs one base fee more.
    expect(tx.fee).toBe('300');
    expect(view.trustline).toEqual({ code: 'USDC', issuer: DEST_ISSUER });
  });

  it('adds it before the path payment when no commission is charged', async () => {
    const { service } = make(
      { [SOURCE]: { balances: UNTRUSTING } },
      { feeWallet: '', feeBps: 0 },
    );

    const view = await service.create(
      { ...consumer, planSwapFeeBps: 0 },
      createDto,
    );

    expect(operationsOf(view.xdr).ops.map((op) => op.type)).toEqual([
      'changeTrust',
      'pathPaymentStrictSend',
    ]);
    expect(view.trustline).toEqual({ code: 'USDC', issuer: DEST_ISSUER });
  });

  it('adds nothing when the source already trusts the asset', async () => {
    const { service } = make();

    const view = await service.create(consumer, createDto);

    const { tx, ops } = operationsOf(view.xdr);
    expect(ops.map((op) => op.type)).toEqual([
      'payment',
      'pathPaymentStrictSend',
    ]);
    expect(tx.fee).toBe('200');
    expect(view.trustline).toBeNull();
  });

  it('never adds a trustline when lumens are bought', async () => {
    const { service } = make({ [SOURCE]: { balances: UNTRUSTING } });

    const view = await service.create(consumer, {
      source: SOURCE,
      amount: '10',
      sourceAssetCode: 'USDC',
      sourceAssetIssuer: DEST_ISSUER,
      destAssetCode: 'XLM',
    });

    const { ops } = operationsOf(view.xdr);
    expect(ops.map((op) => op.type)).toEqual([
      'payment',
      'pathPaymentStrictSend',
    ]);
    expect(view.trustline).toBeNull();
  });

  it('adds nothing for an issuer buying back its own asset', async () => {
    const { service } = make({ [DEST_ISSUER]: { balances: UNTRUSTING } });

    const view = await service.create(consumer, {
      ...createDto,
      source: DEST_ISSUER,
    });

    expect(operationsOf(view.xdr).ops.map((op) => op.type)).not.toContain(
      'changeTrust',
    );
    expect(view.trustline).toBeNull();
  });

  it('refuses a third-party destination that does not trust the asset, saying only it can add the trustline', async () => {
    const stranger = Keypair.random().publicKey();
    const { service, prisma, stellar } = make({
      [stranger]: { balances: UNTRUSTING },
    });

    const err = await service
      .create(consumer, { ...createDto, destination: stranger })
      .then(refused, (e: unknown) => e as ApiError);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(err.code).toBe(ApiErrorCode.TrustlineMissing);
    expect(err.message).toBe(
      `Account ${stranger} has no trustline for USDC:${DEST_ISSUER}, so it ` +
        'cannot receive the swap. Only that account can add the trustline, by ' +
        'signing a transaction of its own: ask its owner to add it, then try again.',
    );
    expect(stellar.loadAccount).toHaveBeenCalledWith(stranger);
    expect(prisma.swap.create).not.toHaveBeenCalled();
  });

  it('never adds a trustline for a third-party destination, even when the source lacks one', async () => {
    const friend = Keypair.random().publicKey();
    const { service } = make({ [SOURCE]: { balances: UNTRUSTING } });

    const view = await service.create(consumer, {
      ...createDto,
      destination: friend,
    });

    const { ops } = operationsOf(view.xdr);
    expect(ops.map((op) => op.type)).toEqual([
      'payment',
      'pathPaymentStrictSend',
    ]);
    expect((ops[1] as Operation.PathPaymentStrictSend).destination).toBe(
      friend,
    );
    expect(view.trustline).toBeNull();
  });

  describe('the reserve the new trustline locks', () => {
    // Three subentries, sponsoring one entry and sponsored for one: the
    // minimum balance with the new trustline is (2 + 3 + 1 - 1 + 1) x 0.5 =
    // 3 XLM. Open offers hold 1 XLM more, the swap sends 10 XLM and the fee is
    // 3 operations x 100 stroops: 14.00003 XLM in all.
    const fields = { subentry_count: 3, num_sponsoring: 1, num_sponsored: 1 };
    function holding(lumens: string) {
      return {
        [SOURCE]: {
          balances: [
            {
              asset_type: 'native',
              balance: lumens,
              selling_liabilities: '1',
            },
          ],
          fields,
        },
      };
    }

    it('builds when the balance covers it to the stroop', async () => {
      const { service } = make(holding('14.00003'));

      const view = await service.create(consumer, createDto);

      expect(view.trustline).toEqual({ code: 'USDC', issuer: DEST_ISSUER });
    });

    it('refuses a stroop short, naming what it needs, instead of building an envelope that fails on-chain', async () => {
      const { service, prisma } = make(holding('14.0000299'));

      const err = await service
        .create(consumer, createDto)
        .then(refused, (e: unknown) => e as ApiError);

      expect(err).toBeInstanceOf(ApiError);
      expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      expect(err.code).toBe(ApiErrorCode.InsufficientBalance);
      expect(err.message).toBe(
        `Account ${SOURCE} cannot pay for the USDC trustline this transaction ` +
          'adds: a trustline locks another 0.5 XLM of its balance, so it needs ' +
          '14.00003 XLM (its new minimum balance of 3 XLM, 1 XLM held by its ' +
          'open offers, the 10 XLM it sends, the 0.00003 XLM network fee) but ' +
          'holds 14.0000299 XLM. Add at least 0.0000001 XLM to it, then try again.',
      );
      expect(prisma.swap.create).not.toHaveBeenCalled();
    });

    it('does not count what the swap sends when it sells an issued asset', async () => {
      // Selling USDC for EURC: no lumens leave the account, so 4.00003 XLM
      // (reserve, offers, fee) is enough.
      const eurcIssuer = Keypair.random().publicKey();
      const { service } = make(holding('4.00003'));

      const view = await service.create(consumer, {
        source: SOURCE,
        amount: '10',
        sourceAssetCode: 'USDC',
        sourceAssetIssuer: DEST_ISSUER,
        destAssetCode: 'EURC',
        destAssetIssuer: eurcIssuer,
      });

      expect(view.trustline).toEqual({ code: 'EURC', issuer: eurcIssuer });
    });

    it('is not checked when no trustline is added', async () => {
      // Far below any reserve, but it already trusts USDC: nothing here
      // changes how such a swap was built before.
      const { service } = make({
        [SOURCE]: {
          balances: [
            { asset_type: 'native', balance: '1' },
            TRUSTING_BALANCES[1],
          ],
        },
      });

      await expect(service.create(consumer, createDto)).resolves.toMatchObject({
        trustline: null,
      });
    });
  });

  it('replays the stored transaction unchanged, trustline included, after the account trusts the asset', async () => {
    const horizon = { [SOURCE]: { balances: UNTRUSTING as unknown[] } };
    const { service, prisma, stellar } = make(horizon);
    const first = await service.create(consumer, createDto, 'trust-key');
    // The wallet has since added the trustline some other way: a replay is
    // still the swap that was built, and never reads the account again.
    horizon[SOURCE].balances = TRUSTING_BALANCES;
    stellar.loadAccount.mockClear();

    const second = await service.create(consumer, createDto, 'trust-key');

    expect(second.id).toBe(first.id);
    expect(second.xdr).toBe(first.xdr);
    expect(second.txHash).toBe(first.txHash);
    expect(second.trustline).toEqual({ code: 'USDC', issuer: DEST_ISSUER });
    expect(prisma.swap.create).toHaveBeenCalledTimes(1);
    expect(stellar.loadAccount).not.toHaveBeenCalled();
  });

  it('reads the trustline back from the stored envelope on a single read', async () => {
    const { service, prisma } = make({ [SOURCE]: { balances: UNTRUSTING } });
    const created = await service.create(consumer, createDto);
    // The fake keeps no relation; the read is scoped by the consumer's name.
    prisma.rows[0].consumer = { apisixUsername: consumer.username };

    const read = await service.findOne(consumer, created.id);

    expect(read.trustline).toEqual({ code: 'USDC', issuer: DEST_ISSUER });
  });
});

describe('SwapsService merchant fee', () => {
  const MERCHANT = Keypair.random().publicKey();

  function make() {
    const prisma = createPrisma();
    const stellar = makeStellar();
    const service = new SwapsService(
      makeConfig(),
      prisma,
      makeEmitter(prisma, { emit: jest.fn() } as any),
      stellar as any,
      new ConsumerResolverService(prisma as never),
      new StellarAccountLoader(stellar as never),
      new SignedTransactionRelay(stellar as never),
      recordTokens,
    );
    return { service, prisma };
  }

  const opsOf = (xdr: string) =>
    (TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction)
      .operations;

  // 1.5% of 10 XLM is 0.15, plus 0.1 fixed: 0.25 to the merchant.
  const merchantFee = { bps: 150, fixed: '0.1', wallet: MERCHANT };

  it('charges the fee wallet nothing when it swaps its own funds', async () => {
    const { service } = make();

    const view = await service.create(consumer, {
      ...createDto,
      source: FEE_WALLET,
    });

    // No payment to itself: the whole amount goes through the path payment.
    const ops = opsOf(view.xdr);
    expect(ops.map((op) => op.type)).toEqual(['pathPaymentStrictSend']);
    expect((ops[0] as Operation.PathPaymentStrictSend).sendAmount).toBe(
      '10.0000000',
    );
    expect(view).toMatchObject({ feeAmount: '0', feeBps: 0 });
  });

  it('pays the merchant by its own payment, deducted from the amount by default', async () => {
    const { service, prisma } = make();

    const view = await service.create(consumer, { ...createDto, merchantFee });

    const ops = opsOf(view.xdr);
    expect(ops.map((op) => op.type)).toEqual([
      'payment',
      'payment',
      'pathPaymentStrictSend',
    ]);
    // The plan commission and the merchant fee stay apart on-chain.
    expect((ops[0] as Operation.Payment).destination).toBe(FEE_WALLET);
    expect((ops[0] as Operation.Payment).amount).toBe('0.0500000');
    expect((ops[1] as Operation.Payment).destination).toBe(MERCHANT);
    expect((ops[1] as Operation.Payment).amount).toBe('0.2500000');
    expect((ops[1] as Operation.Payment).asset.isNative()).toBe(true);
    // 10 − 0.05 plan − 0.25 merchant.
    expect((ops[2] as Operation.PathPaymentStrictSend).sendAmount).toBe(
      '9.7000000',
    );
    const record = {
      bps: 150,
      fixed: '0.1',
      amount: '0.25',
      asset: 'native',
      wallet: MERCHANT,
      paidBy: 'recipient',
    };
    expect(view.merchantFee).toEqual(record);
    expect(prisma.swap.create.mock.calls[0][0].data.merchantFee).toEqual(
      record,
    );
  });

  it('sends the fee on top when the payer pays it, routing the whole amount less the plan fee', async () => {
    const { service } = make();

    const view = await service.create(consumer, {
      ...createDto,
      merchantFee: { ...merchantFee, paidBy: 'payer' },
    });

    const ops = opsOf(view.xdr);
    expect((ops[1] as Operation.Payment).amount).toBe('0.2500000');
    expect((ops[2] as Operation.PathPaymentStrictSend).sendAmount).toBe(
      '9.9500000',
    );
    expect(view.merchantFee?.paidBy).toBe('payer');
  });

  it('quotes the fee without building anything', async () => {
    const { service, prisma } = make();

    const quote = await service.quote(consumer, { ...createDto, merchantFee });

    expect(quote.merchantFee).toMatchObject({
      amount: '0.25',
      wallet: MERCHANT,
    });
    expect(quote.swap.amount).toBe('9.7');
    expect(prisma.swap.create).not.toHaveBeenCalled();
  });

  it('builds no merchant payment and stores no fee when the request names none', async () => {
    const { service } = make();

    const view = await service.create(consumer, createDto);

    expect(opsOf(view.xdr).map((op) => op.type)).toEqual([
      'payment',
      'pathPaymentStrictSend',
    ]);
    expect(view.merchantFee).toBeNull();
  });

  it('refuses a fee paid to the source itself and one that eats the whole amount', async () => {
    const { service } = make();

    await expect(
      service.create(consumer, {
        ...createDto,
        merchantFee: { ...merchantFee, wallet: SOURCE },
      }),
    ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
    await expect(
      service.quote(consumer, {
        ...createDto,
        merchantFee: { fixed: '10', wallet: MERCHANT },
      }),
    ).rejects.toMatchObject({ code: ApiErrorCode.InvalidAmount });
  });

  it.each(['0', '922337203685.4775808'])(
    'refuses %s, which no Stellar operation can carry',
    async (amount) => {
      const { service } = make();
      await expect(
        service.quote(consumer, { ...createDto, amount }),
      ).rejects.toMatchObject({ code: ApiErrorCode.InvalidAmount });
    },
  );
});
