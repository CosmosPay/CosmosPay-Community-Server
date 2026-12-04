import {
  CrossChainSwapStatus,
  LiquidityOperationKind,
  PaymentIntentKind,
  PaymentIntentStatus,
  SwapStatus,
  Usdt0TransferStatus,
} from '@generated/prisma/client';
import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';
import {
  ExplorerCoreActivity,
  chainSwapActivity,
  crossChainSwapActivity,
  liquidityActivity,
  paymentIntentActivity,
  swapActivity,
  usdt0TransferActivity,
} from '@/explorer/explorer-core-activity';
import type { PrismaService } from '@/prisma/prisma.service';

const AT = new Date('2026-12-01T12:00:00.000Z');
const HASH = 'a'.repeat(64);

describe('core activity mappers', () => {
  const swap = {
    id: 'sw_1',
    network: 'public',
    sendAsset: 'native',
    sendAmount: '100',
    status: SwapStatus.SUCCEEDED as SwapStatus,
    txHash: HASH,
    createdAt: AT,
  };

  it('reads a Stellar swap in the response shape', () => {
    expect(swapActivity(swap)).toEqual({
      id: 'sw_1',
      product: 'swaps',
      kind: 'swap',
      network: 'stellar',
      txHash: HASH,
      amount: '100',
      asset: 'XLM',
      status: 'succeeded',
      createdAt: '2026-12-01T12:00:00.000Z',
    });
  });

  /* The hash exists from the build: a swap nobody signed has one no explorer finds. */
  it.each([SwapStatus.PENDING, SwapStatus.EXPIRED])(
    'hides the built hash of a %s Stellar swap or pool operation',
    (status) => {
      expect(swapActivity({ ...swap, status }).txHash).toBeNull();
      expect(
        liquidityActivity({
          id: 'lp_1',
          kind: LiquidityOperationKind.DEPOSIT,
          network: 'testnet',
          status,
          txHash: HASH,
          createdAt: AT,
        }).txHash,
      ).toBeNull();
    },
  );

  it('reads a testnet swap on the explorer’s testnet id', () => {
    expect(swapActivity({ ...swap, network: 'testnet' }).network).toBe(
      'stellar-testnet',
    );
  });

  it('reads a Solana swap, never passing a mint off as a code', () => {
    expect(
      chainSwapActivity({
        id: 'cs_1',
        chain: 'solana',
        network: 'public',
        sendAsset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        sendAmount: '5',
        status: SwapStatus.SUBMITTED,
        txHash: null,
        createdAt: AT,
      }),
    ).toMatchObject({
      network: 'solana',
      asset: null,
      txHash: null,
      status: 'submitted',
    });
  });

  it('reads a cross-chain swap from its origin leg', () => {
    expect(
      crossChainSwapActivity({
        id: 'x_1',
        network: 'public',
        originChain: 'base',
        originAsset: 'USDC',
        amountIn: '12.5',
        depositTxHash: `0x${HASH}`,
        status: CrossChainSwapStatus.PROCESSING,
        createdAt: AT,
      }),
    ).toMatchObject({
      kind: 'cross_chain_swap',
      network: 'base',
      asset: 'USDC',
      amount: '12.5',
      txHash: `0x${HASH}`,
      status: 'processing',
    });
  });

  it('reads a cross-chain swap from a network the explorer lacks as null', () => {
    expect(
      crossChainSwapActivity({
        id: 'x_2',
        network: 'public',
        originChain: 'btc',
        originAsset: 'BTC',
        amountIn: '0.01',
        depositTxHash: null,
        status: CrossChainSwapStatus.AWAITING_DEPOSIT,
        createdAt: AT,
      }).network,
    ).toBeNull();
  });

  it('shows a USDT0 transfer’s hash only once it was submitted', () => {
    const row = {
      id: 'u_1',
      network: 'public',
      amount: '50',
      txHash: HASH,
      submittedAt: null,
      status: Usdt0TransferStatus.PENDING as Usdt0TransferStatus,
      createdAt: AT,
    };
    expect(usdt0TransferActivity(row)).toMatchObject({
      product: 'bridge',
      kind: 'usdt0_transfer',
      network: 'stellar',
      asset: 'USDT0',
      txHash: null,
    });
    expect(
      usdt0TransferActivity({
        ...row,
        submittedAt: AT,
        status: Usdt0TransferStatus.SUBMITTED,
      }).txHash,
    ).toBe(HASH);
  });

  it('reads payment intents on any network, as a link or a request', () => {
    const intent = {
      id: 'pi_1',
      kind: PaymentIntentKind.PAY as PaymentIntentKind,
      chain: 'arc',
      network: 'testnet',
      amount: '10',
      asset: 'USDC',
      txHash: null,
      status: PaymentIntentStatus.PENDING as PaymentIntentStatus,
      createdAt: AT,
    };
    expect(paymentIntentActivity(intent)).toMatchObject({
      product: 'pay',
      kind: 'payment_link',
      network: 'arc-testnet',
      asset: 'USDC',
      status: 'pending',
    });
    expect(
      paymentIntentActivity({
        ...intent,
        kind: PaymentIntentKind.TX,
        chain: 'pol',
        network: 'public',
        asset: 'native',
      }),
    ).toMatchObject({
      kind: 'payment_request',
      network: 'polygon',
      asset: null,
    });
  });

  it('reads a pool withdrawal without passing either asset off as the amount', () => {
    expect(
      liquidityActivity({
        id: 'lp_2',
        kind: LiquidityOperationKind.WITHDRAW,
        network: 'public',
        status: SwapStatus.SUCCEEDED,
        txHash: HASH,
        createdAt: AT,
      }),
    ).toMatchObject({
      product: 'liquidity',
      kind: 'pool_withdraw',
      amount: null,
      asset: null,
      txHash: HASH,
    });
  });
});

describe('ExplorerCoreActivity', () => {
  const table = () => ({ findMany: jest.fn().mockResolvedValue([]) });
  const prisma = {
    swap: table(),
    chainSwap: table(),
    crossChainSwap: table(),
    usdt0Transfer: table(),
    paymentIntent: table(),
    liquidityPoolOperation: table(),
  };
  const registry = new ExplorerActivitySources();
  const core = new ExplorerCoreActivity(
    prisma as unknown as PrismaService,
    registry,
  );
  core.onModuleInit();

  it('registers one source per core table', () => {
    expect(registry.list().map((s) => s.key)).toEqual([
      'swaps',
      'chain-swaps',
      'cross-chain-swaps',
      'usdt0-transfers',
      'payment-intents',
      'liquidity-operations',
    ]);
  });

  /* Only the consumer's own rows, and only the columns the response carries. */
  it('reads each table by the consumer alone, newest first, selecting no secret column', async () => {
    await Promise.all(registry.list().map((s) => s.recent('cons_1', 50)));
    const forbidden = [
      'xdr',
      'uri',
      'memo',
      'idempotencyKey',
      'merchantFee',
      'quote',
      'transaction',
      'raw',
      'consumerId',
      'msg',
      'reference',
      'callback',
      'paidFrom',
      'receiptTo',
      'recipient',
      'refundTo',
      'depositAddress',
    ];
    for (const model of Object.values(prisma)) {
      expect(model.findMany).toHaveBeenCalledTimes(1);
      const [args] = model.findMany.mock.calls[0] as [
        {
          where: unknown;
          orderBy: unknown;
          take: number;
          select: Record<string, boolean>;
        },
      ];
      expect(args.where).toEqual({ consumerId: 'cons_1' });
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
      expect(args.take).toBe(50);
      for (const column of forbidden)
        expect(args.select).not.toHaveProperty(column);
    }
  });
});
