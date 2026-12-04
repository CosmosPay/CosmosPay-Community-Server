import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';
import {
  P2pExplorerActivity,
  p2pRampActivity,
} from '@/native-plugins/eldorado/p2p-explorer-activity';
import type { PrismaService } from '@/prisma/prisma.service';

const AT = new Date('2026-12-01T12:00:00.000Z');

const session = (over: Record<string, unknown> = {}) => ({
  id: 'p2p_1',
  side: 'buy',
  token: 'USDT0',
  amount: '150000',
  chainId: 42161,
  deliveredAmount: null as string | null,
  providerStatus: null as string | null,
  txHash: null as string | null,
  completedAt: null as Date | null,
  createdAt: AT,
  ...over,
});

describe('p2pRampActivity', () => {
  /* A purchase's amount is local money: never shown as the token's. */
  it('shows an open purchase with no token amount yet', () => {
    expect(p2pRampActivity(session())).toEqual({
      id: 'p2p_1',
      product: 'ramps',
      kind: 'p2p_buy',
      network: 'arbitrum',
      txHash: null,
      amount: null,
      asset: 'USDT0',
      status: 'open',
      createdAt: '2026-12-01T12:00:00.000Z',
    });
  });

  it('shows a completed purchase with what was delivered', () => {
    expect(
      p2pRampActivity(
        session({
          deliveredAmount: '99.5',
          providerStatus: 'COMPLETED',
          txHash: '0xabc',
          completedAt: AT,
        }),
      ),
    ).toMatchObject({ amount: '99.5', status: 'completed', txHash: '0xabc' });
  });

  it('shows a sale with the token it puts in, on the sandbox chain', () => {
    expect(
      p2pRampActivity(
        session({
          side: 'sell',
          amount: '25',
          token: 'USDT',
          chainId: 421614,
          providerStatus: 'FIAT_PAID',
        }),
      ),
    ).toMatchObject({
      kind: 'p2p_sell',
      amount: '25',
      network: 'arbitrum-sepolia',
      status: 'fiat_paid',
    });
  });

  it('names a chain the explorer lacks as null', () => {
    expect(p2pRampActivity(session({ chainId: 42220 })).network).toBeNull();
  });
});

describe('P2pExplorerActivity', () => {
  it('registers itself and reads only the sessions the consumer opened itself', async () => {
    const prisma = {
      p2pRampSession: {
        findMany: jest.fn().mockResolvedValue([session()]),
      },
    };
    const registry = new ExplorerActivitySources();
    const source = new P2pExplorerActivity(
      prisma as unknown as PrismaService,
      registry,
    );
    source.onModuleInit();
    expect(registry.list()).toEqual([source]);

    await expect(source.recent('cons_1', 50)).resolves.toHaveLength(1);
    const [args] = prisma.p2pRampSession.findMany.mock.calls[0] as [
      { where: unknown; take: number; select: Record<string, boolean> },
    ];
    // A session a payer opened from one of its payment requests is the payer's.
    expect(args.where).toEqual({
      consumerId: 'cons_1',
      paymentRequestId: null,
    });
    expect(args.take).toBe(50);
    for (const column of [
      'address',
      'currency',
      'paymentMethod',
      'reference',
      'widgetUrl',
      'providerOrderId',
    ]) {
      expect(args.select).not.toHaveProperty(column);
    }
  });
});
