import type { ConfigService } from '@nestjs/config';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  rpc,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  authMatches,
  type CctpBurnCall,
  type CctpFeeTerms,
  evmMintRecipient,
  forwardHook,
  routerExecArgs,
  solanaBytes,
  solanaSetupHook,
  solanaUsdcAccount,
} from '@/cctp/cctp-burn';
import type { CctpMessageView } from '@/cctp/cctp-iris';
import { submitToken, submitTokenKey } from '@/cctp/cctp-submit-token';
import {
  CCTP_CHAIN_IDS,
  CCTP_ROUTER,
  CCTP_ROUTES,
  CCTP_USDC_SAC,
  USDC_ISSUER,
} from '@/cctp/cctp.constants';
import { CctpService } from '@/cctp/cctp.service';
import type { IrisClient } from '@/cctp/iris.client';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import type { RouteLegsService } from '@/route-legs/route-legs.service';
import type { SolanaRpcClient } from '@/solana/solana-rpc.client';
import { SPL_TOKEN_PROGRAM_ID } from '@/solana/solana.constants';
import { StellarAccountLoader } from '@/stellar/account-loader.service';
import type { SorobanRpcClient } from '@/stellar/soroban-rpc.client';

const holder = Keypair.random();
const SOURCE = holder.publicKey();
const FEE_WALLET = Keypair.random().publicKey();
const RECIPIENT = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const SECRET = 'spec-gateway-secret-spec-gateway-secret';
const LATEST_LEDGER = 61_000_000;
const RESOURCE_FEE = 1_500_000;

/** A Solana wallet (owned by the System Program) and its USDC account. */
const SOL_OWNER = '13QkxhNMrTPxoCkRdYdJ65tFuwXPhL5gLS2Z5Nr6gjRK';
const SOL_USDC_ACCOUNT = '6Ta6QEER1jvgZ2yYx5iJwXxtzYqMr6xv7gvxW5ZPX1iW';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';

const prod: GatewayConsumer = {
  username: 'cosmos_public',
  credentialId: null,
  environment: 'prod',
  role: 'public',
  permissions: ['swaps:read', 'swaps:write'],
  organizationId: null,
  plan: null,
  planSwapFeeBps: 50,
};
const dev: GatewayConsumer = { ...prod, environment: 'dev' };

/** Base's fee table on 2026-12-07: 0.052413 USDC to forward, no protocol fee. */
const TERMS: CctpFeeTerms = {
  forwardFee: 52_413n,
  minimumFeeBps: 0,
  finalityThreshold: 1000,
};

// ── Fakes ──────────────────────────────────────────────────────────────────

/** The router call a transaction makes: its `exec` args. */
function execArgs(tx: Transaction): xdr.ScVal[] {
  const op = tx.operations[0] as unknown as {
    func: { invokeContract: { args: xdr.ScVal[] } };
  };
  return op.func.invokeContract.args;
}

function invocation(
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  subs: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args,
        }),
      ),
    subInvocations: subs,
  });
}

/**
 * What the router's simulation records: one source-account entry rooted at
 * `exec`, each call it makes beneath it. `tamper` edits the calls, the way a
 * contract asking for more than the transfer would.
 */
function recordedAuth(
  tx: Transaction,
  tamper?: (
    subs: xdr.SorobanAuthorizedInvocation[],
  ) => xdr.SorobanAuthorizedInvocation[],
): xdr.SorobanAuthorizationEntry {
  const args = execArgs(tx);
  const calls = (args[1] as unknown as { vec: { vec: xdr.ScVal[] }[] }).vec;
  const subs = calls.map(({ vec: [contract, fn, callArgs] }) =>
    invocation(
      Address.fromScVal(contract).toString(),
      String((fn as unknown as { sym: unknown }).sym),
      (callArgs as unknown as { vec: xdr.ScVal[] }).vec,
    ),
  );
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation(
      CCTP_ROUTER,
      'exec',
      args,
      tamper ? tamper(subs) : subs,
    ),
  });
}

interface RpcOptions {
  simulationError?: string;
  tamper?: Parameters<typeof recordedAuth>[1];
}

function fakeRpc(opts: RpcOptions = {}) {
  return {
    passphrase: Networks.PUBLIC,
    latestLedger: jest.fn(async () => LATEST_LEDGER),
    simulate: jest.fn(async (tx: Transaction) => {
      const base = {
        id: '1',
        latestLedger: LATEST_LEDGER,
        events: [],
        _parsed: true,
      };
      if (opts.simulationError) return { ...base, error: opts.simulationError };
      return {
        ...base,
        transactionData: new SorobanDataBuilder().setResourceFee(RESOURCE_FEE),
        minResourceFee: String(RESOURCE_FEE),
        result: {
          auth: [recordedAuth(tx, opts.tamper)],
          retval: xdr.ScVal.scvVoid(),
        },
      };
    }),
    send: jest.fn(async (tx: Transaction) => ({
      status: 'PENDING',
      hash: Buffer.from(tx.hash()).toString('hex'),
      latestLedger: LATEST_LEDGER,
      latestLedgerCloseTime: 1,
    })),
    getTransaction: jest.fn(async (hash: string): Promise<any> => ({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      txHash: hash,
      ledger: LATEST_LEDGER + 2,
    })),
  };
}

/** An account as Horizon loads it. */
function horizonAccount(
  address: string,
  opts: { usdc?: string | null; xlm?: string } = {},
) {
  const balances: any[] = [
    { asset_type: 'native', balance: opts.xlm ?? '100' },
  ];
  if (opts.usdc !== null) {
    balances.push({
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
      balance: opts.usdc ?? '500',
    });
  }
  return Object.assign(new Account(address, '4100'), {
    balances,
    subentry_count: 1,
  });
}

interface SetupOptions extends RpcOptions {
  holder?: ReturnType<typeof horizonAccount>;
  feeWallet?: ReturnType<typeof horizonAccount> | null;
  terms?: CctpFeeTerms;
  message?: CctpMessageView | null;
  /** Solana program owning each address; absent is an account that does not exist. */
  owners?: Record<string, string>;
  /** What `RouteLegsService.verify` does: clear the leg (default) or refuse it. */
  routeLeg?: 'waived' | ApiError;
}

function setup(opts: SetupOptions = {}) {
  const cfg: Record<string, unknown> = {
    nodeEnv: 'test',
    swapCommissionDevWaiver: false,
    stellar: {
      network: 'testnet',
      baseFee: '100',
      timeoutSeconds: 300,
      swap: {
        feeWallet: opts.feeWallet === null ? '' : FEE_WALLET,
        feeBps: 50,
      },
    },
    apisix: { gatewaySecret: SECRET },
  };
  const config = { get: (key: string) => cfg[key] } as unknown as ConfigService<
    any,
    true
  >;
  const accounts = new StellarAccountLoader({} as never);
  const held = opts.holder ?? horizonAccount(SOURCE);
  const feeWallet = opts.feeWallet ?? horizonAccount(FEE_WALLET);
  const load = jest
    .spyOn(accounts, 'load')
    .mockImplementation(async (_network, address) => {
      if (address === SOURCE) return held as never;
      if (address === FEE_WALLET && feeWallet) return feeWallet as never;
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `Account ${address} not found or not funded on the public network`,
      );
    });
  const rpcClient = fakeRpc(opts);
  const owners = opts.owners ?? {};
  const solana = {
    getAccountOwner: jest.fn(
      async (_network: string, address: string) => owners[address] ?? null,
    ),
  };
  const iris = {
    feeTerms: jest.fn(async () => opts.terms ?? TERMS),
    message: jest.fn(async () => opts.message ?? null),
  };
  const routeLegs = {
    verify: jest.fn(async () => {
      if (opts.routeLeg instanceof ApiError) throw opts.routeLeg;
      return { anchorKind: 'swap', anchorId: 'swap_1', legKind: 'cctp' };
    }),
    claim: jest.fn(async () => undefined),
  };
  const service = new CctpService(
    config,
    accounts,
    rpcClient as unknown as SorobanRpcClient,
    solana as unknown as SolanaRpcClient,
    iris as unknown as IrisClient,
    routeLegs as unknown as RouteLegsService,
  );
  const pause = jest
    .spyOn(service as any, 'pause')
    .mockResolvedValue(undefined);
  return { service, rpc: rpcClient, iris, solana, load, pause, routeLegs };
}

async function refusal(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; status: number }> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ApiError) {
      const body = err.getResponse() as { message: string };
      return { code: err.code, message: body.message, status: err.getStatus() };
    }
    throw err;
  }
  throw new Error('expected a refusal');
}

function signed(xdrB64: string, signer = holder): string {
  const tx = TransactionBuilder.fromXDR(xdrB64, Networks.PUBLIC) as Transaction;
  tx.sign(signer);
  return tx.toXDR();
}

const DTO = {
  source: SOURCE,
  to: 'base' as const,
  recipient: RECIPIENT.toLowerCase(),
  amount: '100.0000001',
};

afterEach(() => jest.restoreAllMocks());

// ── Routes ─────────────────────────────────────────────────────────────────

describe('CctpService.routes', () => {
  it('lists every route on mainnet, Ethereum first', () => {
    const body = setup().service.routes(prod);
    expect(body).toMatchObject({
      network: 'public',
      available: true,
      domain: 27,
      router: CCTP_ROUTER,
      token: { code: 'USDC', issuer: USDC_ISSUER, contract: CCTP_USDC_SAC },
    });
    expect(body.routes.map((r) => r.chain)).toEqual(CCTP_CHAIN_IDS);
    expect(body.routes[0]).toMatchObject({ chain: 'eth', domain: 0 });
  });

  it('lists none for a dev key', () => {
    expect(setup().service.routes(dev)).toMatchObject({
      available: false,
      routes: [],
    });
  });
});

// ── Quote ──────────────────────────────────────────────────────────────────

describe('CctpService.quote', () => {
  it('prices the commission, the burn and the worst case received', async () => {
    const { service, iris } = setup();
    await expect(
      service.quote(prod, { to: 'base', amount: '100.0000001' }),
    ).resolves.toEqual({
      to: 'base',
      domain: 6,
      amount: '100.0000001',
      feeBps: 50,
      feeAmount: '0.5',
      amountBurned: '99.5',
      dust: '0.0000001',
      maxFee: '0.052413',
      amountReceived: '99.447587',
      finality: 'fast',
      minFinalityThreshold: 1000,
      recipientSetup: false,
      timeEstimateSeconds: 60,
      minAmount: '1',
      maxAmount: '10000000',
    });
    expect(iris.feeTerms).toHaveBeenCalledWith(6, false);
  });

  it('charges no commission when the source is the fee wallet', async () => {
    const { service } = setup();
    await expect(
      service.quote(prod, { to: 'eth', amount: '10', source: FEE_WALLET }),
    ).resolves.toMatchObject({ feeBps: 0, feeAmount: '0', amountBurned: '10' });
  });

  it('prices a later leg of a chained route with no commission', async () => {
    const { service, routeLegs } = setup();
    await expect(
      service.quote(prod, { to: 'base', amount: '100', routeLeg: true }),
    ).resolves.toMatchObject({
      feeBps: 0,
      feeAmount: '0',
      amountBurned: '100',
    });
    // A quote moves nothing, so nothing is checked.
    expect(routeLegs.verify).not.toHaveBeenCalled();
  });

  it('prices the token account setup for a Solana wallet that has none', async () => {
    const { service, iris } = setup({
      owners: { [SOL_OWNER]: SYSTEM_PROGRAM },
    });
    await expect(
      service.quote(prod, { to: 'solana', amount: '10', recipient: SOL_OWNER }),
    ).resolves.toMatchObject({ recipientSetup: true, domain: 5 });
    expect(iris.feeTerms).toHaveBeenCalledWith(5, true);
  });

  it('refuses a dev key, too small an amount and one the fee eats', async () => {
    const { service } = setup({
      terms: { ...TERMS, forwardFee: 2_000_000n },
    });
    expect(
      await refusal(service.quote(dev, { to: 'base', amount: '10' })),
    ).toMatchObject({ status: 400, code: ApiErrorCode.NetworkUnsupported });
    expect(
      await refusal(service.quote(prod, { to: 'base', amount: '0.9999999' })),
    ).toMatchObject({
      code: ApiErrorCode.InvalidAmount,
      message: 'amount must be at least 1 USDC',
    });
    expect(
      await refusal(service.quote(prod, { to: 'base', amount: '1.5' })),
    ).toMatchObject({
      code: ApiErrorCode.InvalidAmount,
      message: expect.stringContaining('does not cover the bridge fee to Base'),
    });
  });

  it('refuses more than the bridge burns in one transfer', async () => {
    expect(
      await refusal(
        setup().service.quote(prod, { to: 'base', amount: '20000000' }),
      ),
    ).toMatchObject({
      code: ApiErrorCode.InvalidAmount,
      message: expect.stringContaining('burns at most 10000000 USDC'),
    });
  });
});

// ── Create ─────────────────────────────────────────────────────────────────

describe('CctpService.create', () => {
  /** The call the service must have built for {@link DTO}. */
  const expectedCall = (edit: Partial<CctpBurnCall> = {}): CctpBurnCall => ({
    source: SOURCE,
    commission: 5_000_000n,
    feeWallet: FEE_WALLET,
    burned: 995_000_000n,
    domain: 6,
    mintRecipient: evmMintRecipient(RECIPIENT),
    maxFee: 524_130n,
    minFinalityThreshold: 1000,
    hookData: forwardHook(),
    expirationLedger: LATEST_LEDGER + 1000,
    ...edit,
  });

  it('builds the router call, authorized exactly, with its submit token', async () => {
    const { service, rpc: node } = setup();
    const body = await service.create(prod, DTO);

    expect(body).toMatchObject({
      to: 'base',
      source: SOURCE,
      recipient: RECIPIENT,
      feeAmount: '0.5',
      amountBurned: '99.5',
      dust: '0.0000001',
      maxFee: '0.052413',
      amountReceived: '99.447587',
      feeWallet: FEE_WALLET,
      mintRecipient: `${'00'.repeat(12)}${RECIPIENT.slice(2).toLowerCase()}`,
      hookData: forwardHook().toString('hex'),
      expirationLedger: LATEST_LEDGER + 1000,
    });
    const tx = TransactionBuilder.fromXDR(
      body.xdr,
      Networks.PUBLIC,
    ) as Transaction;
    expect(Buffer.from(tx.hash()).toString('hex')).toBe(body.txHash);
    expect(body.submitToken).toBe(
      submitToken(submitTokenKey(SECRET), 'cosmos_public', body.txHash),
    );
    const op = tx.operations[0] as unknown as {
      auth: xdr.SorobanAuthorizationEntry[];
    };
    expect(execArgs(tx).map((a) => a.toXDR('base64'))).toEqual(
      routerExecArgs(expectedCall()).map((a) => a.toXDR('base64')),
    );
    expect(authMatches(op.auth, expectedCall())).toBe(true);
    expect(BigInt(tx.fee)).toBeGreaterThan(BigInt(RESOURCE_FEE));
    expect(body.networkFee).toBe((Number(tx.fee) / 1e7).toString());
    expect(Date.parse(body.expiresAt)).toBe(
      Number(tx.timeBounds?.maxTime) * 1000,
    );
    expect(node.simulate).toHaveBeenCalledTimes(1);
  });

  it('sends no commission when the plan charges none', async () => {
    const { service } = setup();
    const body = await service.create({ ...prod, planSwapFeeBps: 0 }, DTO);
    const tx = TransactionBuilder.fromXDR(
      body.xdr,
      Networks.PUBLIC,
    ) as Transaction;
    expect(body).toMatchObject({ feeBps: 0, feeAmount: '0', feeWallet: null });
    expect(
      authMatches(
        (
          tx.operations[0] as unknown as {
            auth: xdr.SorobanAuthorizationEntry[];
          }
        ).auth,
        expectedCall({
          commission: 0n,
          feeWallet: null,
          burned: 1_000_000_000n,
          maxFee: 524_130n,
        }),
      ),
    ).toBe(true);
  });

  it('charges no commission after the swap that paid the route, and claims it', async () => {
    const { service, routeLegs } = setup();
    const routeAfter = { kind: 'swap' as const, id: 'swap_1' };
    const body = await service.create(prod, { ...DTO, routeAfter });
    expect(body).toMatchObject({ feeBps: 0, feeAmount: '0', feeWallet: null });
    expect(routeLegs.verify).toHaveBeenCalledWith(prod, routeAfter, {
      kind: 'cctp',
      source: SOURCE,
      asset: { code: 'USDC', issuer: USDC_ISSUER },
      amount: '100.0000001',
    });
    const tx = TransactionBuilder.fromXDR(
      body.xdr,
      Networks.PUBLIC,
    ) as Transaction;
    expect(routeLegs.claim).toHaveBeenCalledWith(
      expect.objectContaining({ anchorId: 'swap_1' }),
      { sequence: tx.sequence, legRef: body.txHash },
    );
    expect(
      authMatches(
        (
          tx.operations[0] as unknown as {
            auth: xdr.SorobanAuthorizationEntry[];
          }
        ).auth,
        expectedCall({
          commission: 0n,
          feeWallet: null,
          burned: 1_000_000_000n,
        }),
      ),
    ).toBe(true);
  });

  it('refuses a leg routeAfter does not clear, building nothing', async () => {
    const refusal = ApiError.badRequest(
      ApiErrorCode.RouteLegRefused,
      'The swap routeAfter names has not succeeded on the ledger.',
    );
    const { service, rpc: node, routeLegs } = setup({ routeLeg: refusal });
    await expect(
      service.create(prod, {
        ...DTO,
        routeAfter: { kind: 'swap', id: 'swap_1' },
      }),
    ).rejects.toBe(refusal);
    expect(node.simulate).not.toHaveBeenCalled();
    expect(routeLegs.claim).not.toHaveBeenCalled();
  });

  it('checks no routeAfter when the plan charges nothing to waive', async () => {
    const { service, routeLegs } = setup();
    await service.create(
      { ...prod, planSwapFeeBps: 0 },
      { ...DTO, routeAfter: { kind: 'swap', id: 'swap_1' } },
    );
    expect(routeLegs.verify).not.toHaveBeenCalled();
    expect(routeLegs.claim).not.toHaveBeenCalled();
  });

  it('refuses a fee above the maxFee accepted, before anything is simulated', async () => {
    const { service, rpc: node } = setup();
    expect(
      await refusal(service.create(prod, { ...DTO, maxFee: '0.05' })),
    ).toMatchObject({
      status: 400,
      code: ApiErrorCode.QuoteExpired,
      message: expect.stringContaining('rose to 0.052413 USDC'),
    });
    expect(node.simulate).not.toHaveBeenCalled();
    await expect(
      service.create(prod, { ...DTO, maxFee: '0.052413' }),
    ).resolves.toBeDefined();
  });

  it('refuses an account without USDC or with too little of it', async () => {
    expect(
      await refusal(
        setup({
          holder: horizonAccount(SOURCE, { usdc: null }),
        }).service.create(prod, DTO),
      ),
    ).toMatchObject({ code: ApiErrorCode.TrustlineMissing });
    expect(
      await refusal(
        setup({
          holder: horizonAccount(SOURCE, { usdc: '99' }),
        }).service.create(prod, DTO),
      ),
    ).toMatchObject({ code: ApiErrorCode.InsufficientBalance });
  });

  it('refuses an account that cannot pay the network fee', async () => {
    expect(
      await refusal(
        setup({
          holder: horizonAccount(SOURCE, { xlm: '1.5' }),
        }).service.create(prod, DTO),
      ),
    ).toMatchObject({
      code: ApiErrorCode.InsufficientBalance,
      message: expect.stringContaining('network fee'),
    });
  });

  it('is misconfigured when the commission wallet does not trust USDC', async () => {
    expect(
      await refusal(
        setup({
          feeWallet: horizonAccount(FEE_WALLET, { usdc: null }),
        }).service.create(prod, DTO),
      ),
    ).toMatchObject({ status: 503, code: ApiErrorCode.Misconfigured });
  });

  it('hands nothing out when the simulation asks for more authorization', async () => {
    const extra = invocation(CCTP_USDC_SAC, 'transfer', []);
    const { service } = setup({ tamper: (subs) => [...subs, extra] });
    expect(await refusal(service.create(prod, DTO))).toMatchObject({
      status: 502,
      code: ApiErrorCode.ProviderError,
    });
  });

  it('answers a refusal in simulation as the bridge refusing the transfer', async () => {
    const { service } = setup({
      simulationError: 'HostError: Error(Contract, #7)\n\nEvent log: ...',
    });
    expect(await refusal(service.create(prod, DTO))).toEqual({
      status: 400,
      code: ApiErrorCode.ProviderError,
      message:
        'The USDC bridge refused the transfer: HostError: Error(Contract, #7)',
    });
  });

  it.each([
    ['a mistyped checksum', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'],
    ['the zero address', `0x${'0'.repeat(40)}`],
    ['a Solana address', SOL_OWNER],
  ])('refuses an EVM recipient that is %s', async (_, recipient) => {
    expect(
      await refusal(setup().service.create(prod, { ...DTO, recipient })),
    ).toMatchObject({ code: ApiErrorCode.ValidationFailed });
  });

  it('mints to a Solana wallet’s USDC account, opening it when missing', async () => {
    const missing = await setup({
      owners: { [SOL_OWNER]: SYSTEM_PROGRAM },
    }).service.create(prod, { ...DTO, to: 'solana', recipient: SOL_OWNER });
    expect(missing).toMatchObject({
      recipient: SOL_OWNER,
      recipientSetup: true,
      mintRecipient: solanaBytes(SOL_USDC_ACCOUNT).toString('hex'),
      hookData: solanaSetupHook(SOL_OWNER).toString('hex'),
    });
    expect(solanaUsdcAccount(SOL_OWNER, CCTP_ROUTES.solana.token)).toBe(
      SOL_USDC_ACCOUNT,
    );

    const existing = await setup({
      owners: {
        [SOL_OWNER]: SYSTEM_PROGRAM,
        [SOL_USDC_ACCOUNT]: SPL_TOKEN_PROGRAM_ID,
      },
    }).service.create(prod, { ...DTO, to: 'solana', recipient: SOL_OWNER });
    expect(existing).toMatchObject({
      recipientSetup: false,
      hookData: forwardHook().toString('hex'),
    });
  });

  it('refuses a Solana token account given as the recipient', async () => {
    const { service } = setup({
      owners: { [SOL_USDC_ACCOUNT]: SPL_TOKEN_PROGRAM_ID },
    });
    expect(
      await refusal(
        service.create(prod, {
          ...DTO,
          to: 'solana',
          recipient: SOL_USDC_ACCOUNT,
        }),
      ),
    ).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
      message: expect.stringContaining('is a token account, not a wallet'),
    });
  });

  it('refuses a dev key', async () => {
    expect(await refusal(setup().service.create(dev, DTO))).toMatchObject({
      code: ApiErrorCode.NetworkUnsupported,
    });
  });
});

// ── Submit ─────────────────────────────────────────────────────────────────

describe('CctpService.submit', () => {
  async function built(opts: SetupOptions = {}) {
    const ctx = setup(opts);
    const body = await ctx.service.create(prod, DTO);
    return { ...ctx, body, xdr: signed(body.xdr) };
  }

  it('relays the transaction it built and waits for the ledger', async () => {
    const { service, rpc: node, body, xdr: signedXdr } = await built();
    await expect(
      service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
    ).resolves.toEqual({
      hash: body.txHash,
      status: 'SUCCESS',
      ledger: LATEST_LEDGER + 2,
      error: null,
    });
    expect(node.send).toHaveBeenCalledTimes(1);
  });

  it('refuses a token of another consumer or transaction, before relaying', async () => {
    const { service, rpc: node, body, xdr: signedXdr } = await built();
    const other = submitToken(
      submitTokenKey(SECRET),
      'merchant_a',
      body.txHash,
    );
    for (const token of [other, 'A'.repeat(43), '']) {
      expect(
        await refusal(
          service.submit(prod, { xdr: signedXdr, submitToken: token }),
        ),
      ).toMatchObject({ status: 400, code: ApiErrorCode.ValidationFailed });
    }
    expect(
      await refusal(
        service.submit(
          { ...prod, username: 'merchant_a' },
          { xdr: signedXdr, submitToken: body.submitToken },
        ),
      ),
    ).toMatchObject({ code: ApiErrorCode.ValidationFailed });
    expect(node.send).not.toHaveBeenCalled();
  });

  it('refuses an unsigned transaction and one that is not a transfer', async () => {
    const { service, rpc: node, body } = await built();
    expect(
      await refusal(
        service.submit(prod, { xdr: body.xdr, submitToken: body.submitToken }),
      ),
    ).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
      message: expect.stringContaining('no signatures'),
    });

    const transfer = new TransactionBuilder(new Account(SOURCE, '1'), {
      fee: '100',
      networkPassphrase: Networks.PUBLIC,
    })
      .addOperation(
        new Contract(CCTP_USDC_SAC).call(
          'transfer',
          new Address(SOURCE).toScVal(),
          new Address(FEE_WALLET).toScVal(),
          xdr.ScVal.scvI32(1),
        ),
      )
      .setTimeout(300)
      .build();
    transfer.sign(holder);
    const hash = Buffer.from(transfer.hash()).toString('hex');
    expect(
      await refusal(
        service.submit(prod, {
          xdr: transfer.toXDR(),
          submitToken: submitToken(
            submitTokenKey(SECRET),
            'cosmos_public',
            hash,
          ),
        }),
      ),
    ).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
      message: expect.stringContaining('not a USDC bridge transfer'),
    });
    expect(node.send).not.toHaveBeenCalled();
  });

  it('refuses a transaction past its time bounds', async () => {
    const { service, body, xdr: signedXdr } = await built();
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(body.expiresAt) + 1000);
    expect(
      await refusal(
        service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
      ),
    ).toMatchObject({ code: ApiErrorCode.Expired });
  });

  it('polls the ledger until the transaction lands', async () => {
    const { service, rpc: node, pause, body, xdr: signedXdr } = await built();
    node.getTransaction
      .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.FAILED,
        ledger: LATEST_LEDGER + 3,
      });
    await expect(
      service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
    ).resolves.toMatchObject({
      status: 'FAILED',
      ledger: LATEST_LEDGER + 3,
      error: expect.stringContaining('no USDC was burned'),
    });
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('answers PENDING when the ledger has not shown it within the wait', async () => {
    const { service, rpc: node, pause, body, xdr: signedXdr } = await built();
    node.getTransaction.mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    });
    await expect(
      service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
    ).resolves.toMatchObject({ status: 'PENDING', ledger: null });
    expect(pause).toHaveBeenCalledTimes(14);
  });

  it('answers a refused broadcast as ERROR, unless the ledger already has it', async () => {
    const { service, rpc: node, body, xdr: signedXdr } = await built();
    node.send.mockResolvedValue({ status: 'ERROR' } as never);
    node.getTransaction.mockResolvedValueOnce({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    });
    await expect(
      service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
    ).resolves.toEqual({
      hash: body.txHash,
      status: 'ERROR',
      ledger: null,
      error:
        'The Stellar network refused the transaction. Nothing was charged.',
    });
    await expect(
      service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
    ).resolves.toMatchObject({ status: 'SUCCESS' });
  });

  it('is a 503 when the network asks to try again later', async () => {
    const { service, rpc: node, body, xdr: signedXdr } = await built();
    node.send.mockResolvedValue({ status: 'TRY_AGAIN_LATER' } as never);
    expect(
      await refusal(
        service.submit(prod, { xdr: signedXdr, submitToken: body.submitToken }),
      ),
    ).toMatchObject({ status: 503, code: ApiErrorCode.ProviderUnavailable });
  });
});

// ── Status ─────────────────────────────────────────────────────────────────

describe('CctpService.status', () => {
  const HASH = 'ab'.repeat(32);
  const MINTED: CctpMessageView = {
    stage: 'complete',
    destinationDomain: 6,
    amount: 68_080_712n,
    maxFee: 80_712n,
    feeExecuted: 80_712n,
    forwardTxHash: `0x${'5a'.repeat(32)}`,
    destinationTxHash: `0x${'5a'.repeat(32)}`,
    delayReason: null,
  };

  it('reads a minted transfer from the attestation API', async () => {
    const { service, rpc: node } = setup({ message: MINTED });
    await expect(service.status(prod, HASH.toUpperCase())).resolves.toEqual({
      hash: HASH,
      status: 'complete',
      to: 'base',
      domain: 6,
      amountBurned: '68.080712',
      fee: '0.080712',
      amountReceived: '68',
      forwardTxHash: MINTED.forwardTxHash,
      destinationTxHash: MINTED.destinationTxHash,
      delayReason: null,
      error: null,
    });
    expect(node.getTransaction).not.toHaveBeenCalled();
  });

  it('reports a relay failure and an attestation in progress', async () => {
    await expect(
      setup({
        message: { ...MINTED, stage: 'failed', feeExecuted: null },
      }).service.status(prod, HASH),
    ).resolves.toMatchObject({
      status: 'failed',
      fee: null,
      amountReceived: null,
      error: 'The bridge could not mint on the destination.',
    });
    await expect(
      setup({
        message: {
          ...MINTED,
          stage: 'attesting',
          feeExecuted: null,
          destinationTxHash: null,
          delayReason: 'insufficient_fee',
        },
      }).service.status(prod, HASH),
    ).resolves.toMatchObject({
      status: 'attesting',
      delayReason: 'insufficient_fee',
    });
  });

  it('asks the ledger until the bridge has seen the burn', async () => {
    const ctx = setup();
    const body = await ctx.service.create(prod, DTO);
    const envelopeXdr = signed(body.xdr);

    ctx.rpc.getTransaction.mockResolvedValueOnce({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    });
    await expect(ctx.service.status(prod, body.txHash)).resolves.toMatchObject({
      status: 'pending',
      to: null,
    });

    ctx.rpc.getTransaction.mockResolvedValueOnce({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      envelopeXdr,
    });
    await expect(ctx.service.status(prod, body.txHash)).resolves.toMatchObject({
      status: 'attesting',
    });

    ctx.rpc.getTransaction.mockResolvedValueOnce({
      status: rpc.Api.GetTransactionStatus.FAILED,
      envelopeXdr,
    });
    await expect(ctx.service.status(prod, body.txHash)).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringContaining('no USDC was burned'),
    });
  });

  it('is a 404 for a transaction that is not a transfer of this kind', async () => {
    const { service, rpc: node } = setup();
    const other = new TransactionBuilder(new Account(SOURCE, '1'), {
      fee: '100',
      networkPassphrase: Networks.PUBLIC,
    })
      .addOperation(new Contract(CCTP_USDC_SAC).call('decimals'))
      .setTimeout(300)
      .build();
    node.getTransaction.mockResolvedValueOnce({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      envelopeXdr: other.toXDR(),
    });
    expect(await refusal(service.status(prod, HASH))).toMatchObject({
      status: 404,
    });
  });

  it('refuses a malformed hash and a dev key', async () => {
    const { service } = setup();
    expect(await refusal(service.status(prod, 'abc'))).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
    });
    expect(await refusal(service.status(dev, HASH))).toMatchObject({
      code: ApiErrorCode.NetworkUnsupported,
    });
  });
});
