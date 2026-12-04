import { ProtectedPaymentStatus } from '@generated/prisma/client';
import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';
import {
  ProtectedPaymentExplorerActivity,
  protectedPaymentActivity,
} from '@/native-plugins/trustless-work/protected-payment-explorer-activity';
import type { PrismaService } from '@/prisma/prisma.service';

const AT = new Date('2026-12-01T12:00:00.000Z');

const payment = {
  id: '0b8f4c6e-2a71-4c1e-9d3b-5f7a8e9c1d20',
  network: 'testnet',
  status: ProtectedPaymentStatus.FUNDED as ProtectedPaymentStatus,
  amount: '120',
  asset: 'USDC',
  createdAt: AT,
};

describe('protectedPaymentActivity', () => {
  it('reads a protected payment in the response shape, with no transaction', () => {
    expect(protectedPaymentActivity(payment)).toEqual({
      id: payment.id,
      product: 'protected-payments',
      kind: 'protected_payment',
      network: 'stellar-testnet',
      txHash: null,
      amount: '120',
      asset: 'USDC',
      status: 'funded',
      createdAt: '2026-12-01T12:00:00.000Z',
    });
  });
});

describe('ProtectedPaymentExplorerActivity', () => {
  it('registers itself and reads the consumer’s own payments, no party or text', async () => {
    const prisma = {
      protectedPayment: { findMany: jest.fn().mockResolvedValue([payment]) },
    };
    const registry = new ExplorerActivitySources();
    const source = new ProtectedPaymentExplorerActivity(
      prisma as unknown as PrismaService,
      registry,
    );
    source.onModuleInit();
    expect(registry.list()).toEqual([source]);

    await expect(source.recent('cons_1', 50)).resolves.toHaveLength(1);
    const [args] = prisma.protectedPayment.findMany.mock.calls[0] as [
      { where: unknown; take: number; select: Record<string, boolean> },
    ];
    expect(args.where).toEqual({ consumerId: 'cons_1' });
    expect(args.take).toBe(50);
    for (const column of [
      'title',
      'description',
      'reference',
      'buyerAddress',
      'merchantAddress',
      'evidence',
      'disputeReason',
      'resolution',
    ]) {
      expect(args.select).not.toHaveProperty(column);
    }
  });
});
