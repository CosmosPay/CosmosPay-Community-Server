import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ExplorerActivity } from '@/explorer/explorer-account';
import {
  ExplorerActivitySources,
  type ExplorerActivitySource,
} from '@/explorer/explorer-activity-sources';
import { explorerNetworkOfEvmChainId } from '@/explorer/explorer-networks';
import { PrismaService } from '@/prisma/prisma.service';

/** The columns of a P2P session the explorer's feed reads. */
export interface P2pRampActivityRow {
  id: string;
  side: string;
  token: string;
  amount: string;
  chainId: number;
  deliveredAmount: string | null;
  providerStatus: string | null;
  txHash: string | null;
  completedAt: Date | null;
  createdAt: Date;
}

/**
 * A purchase or sale as the explorer shows it: the token side only. A purchase's
 * `amount` is local money, so its token amount is what was DELIVERED (null until
 * the marketplace reports it); a sale's `amount` is the token it puts in. The
 * currency, payment method, widget link and order id stay here.
 */
export function p2pRampActivity(row: P2pRampActivityRow): ExplorerActivity {
  const buy = row.side === 'buy';
  return {
    id: row.id,
    product: 'ramps',
    kind: buy ? 'p2p_buy' : 'p2p_sell',
    network: explorerNetworkOfEvmChainId(row.chainId),
    txHash: row.txHash,
    amount: buy ? row.deliveredAmount : row.amount,
    asset: row.token,
    status: row.completedAt
      ? 'completed'
      : (row.providerStatus?.toLowerCase() ?? 'open'),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The `eldorado` plugin's share of the explorer's activity feed: the P2P
 * purchases and sales the consumer itself opened. A session opened from one of
 * its payment requests (`paymentRequestId`) is left out: a payer opened it on a
 * keyless route, so it is the payer's purchase, not the account's.
 */
@Injectable()
export class P2pExplorerActivity
  implements ExplorerActivitySource, OnModuleInit
{
  readonly key = 'p2p-ramps';

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ExplorerActivitySources,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async recent(consumerId: string, limit: number): Promise<ExplorerActivity[]> {
    const rows = await this.prisma.p2pRampSession.findMany({
      where: { consumerId, paymentRequestId: null },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        side: true,
        token: true,
        amount: true,
        chainId: true,
        deliveredAmount: true,
        providerStatus: true,
        txHash: true,
        completedAt: true,
        createdAt: true,
      },
    });
    return rows.map(p2pRampActivity);
  }
}
