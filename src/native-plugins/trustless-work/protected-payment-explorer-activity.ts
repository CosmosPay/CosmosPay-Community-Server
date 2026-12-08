import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ProtectedPaymentStatus } from '@generated/prisma/client';
import type { ExplorerActivity } from '@/explorer/explorer-account';
import {
  ExplorerActivitySources,
  type ExplorerActivitySource,
} from '@/explorer/explorer-activity-sources';
import { explorerNetworkOf } from '@/explorer/explorer-networks';
import { PrismaService } from '@/prisma/prisma.service';

/** The columns of a protected payment the explorer's feed reads. */
export interface ProtectedPaymentActivityRow {
  id: string;
  network: string;
  status: ProtectedPaymentStatus;
  amount: string;
  asset: string;
  createdAt: Date;
}

/**
 * A protected payment as the explorer shows it. No transaction hash: a payment
 * spans several (deploy, fund, release), and the contract id is not one. The
 * title, description, reference, parties, evidence and dispute stay here.
 */
export function protectedPaymentActivity(
  row: ProtectedPaymentActivityRow,
): ExplorerActivity {
  return {
    id: row.id,
    product: 'protected-payments',
    kind: 'protected_payment',
    network: explorerNetworkOf('stellar', row.network),
    txHash: null,
    amount: row.amount,
    asset: row.asset,
    status: row.status.toLowerCase(),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The `trustless-work` plugin's share of the explorer's activity feed: the
 * protected payments the consumer created as the merchant. A payment it only
 * paid into as a buyer is another merchant's row, and is never read here.
 */
@Injectable()
export class ProtectedPaymentExplorerActivity
  implements ExplorerActivitySource, OnModuleInit
{
  readonly key = 'protected-payments';

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ExplorerActivitySources,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async recent(consumerId: string, limit: number): Promise<ExplorerActivity[]> {
    const rows = await this.prisma.protectedPayment.findMany({
      where: { consumerId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        network: true,
        status: true,
        amount: true,
        asset: true,
        createdAt: true,
      },
    });
    return rows.map(protectedPaymentActivity);
  }
}
