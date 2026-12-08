import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  LiquidityOperationKind,
  PaymentIntentKind,
  SwapStatus,
  Usdt0TransferStatus,
  type CrossChainSwapStatus,
  type PaymentIntentStatus,
} from '@generated/prisma/client';
import { USDT0_ASSET_CODE } from '@/usdt0/usdt0.constants';
import { assetCode, type ExplorerActivity } from '@/explorer/explorer-account';
import {
  ExplorerActivitySources,
  type ExplorerActivitySource,
} from '@/explorer/explorer-activity-sources';
import { explorerNetworkOf } from '@/explorer/explorer-networks';
import { PrismaService } from '@/prisma/prisma.service';

/*
 * The core tables in the explorer's feed, and how each row reads there. Pure
 * mappers first, so the spec reaches every rule without a database; the
 * provider below only selects the columns they read and registers the sources.
 *
 * Every table here is keyed by the consumer whose credential wrote the row, and
 * the explorer asks only for the account's own consumer, so no row is ever
 * another tenant's. What a row says is limited to `ExplorerActivity`: no
 * idempotency key, memo, merchant fee, XDR, quote or provider payload.
 */

const iso = (d: Date) => d.toISOString();
const lower = (s: string) => s.toLowerCase();

/**
 * Whether a Stellar swap or liquidity row's transaction reached the ledger. Its
 * hash is computed when the envelope is BUILT, so a row nobody signed carries a
 * hash no explorer will ever find: only a submitted one is shown. A `Record`, so
 * a new status fails `tsc` until it is decided here.
 */
export const STELLAR_TX_SENT: Record<SwapStatus, boolean> = {
  [SwapStatus.PENDING]: false,
  [SwapStatus.SUBMITTED]: true,
  [SwapStatus.SUCCEEDED]: true,
  [SwapStatus.FAILED]: true,
  [SwapStatus.EXPIRED]: false,
};

export interface SwapRow {
  id: string;
  network: string;
  sendAsset: string;
  sendAmount: string;
  status: SwapStatus;
  txHash: string;
  createdAt: Date;
}

export function swapActivity(row: SwapRow): ExplorerActivity {
  return {
    id: row.id,
    product: 'swaps',
    kind: 'swap',
    network: explorerNetworkOf('stellar', row.network),
    txHash: STELLAR_TX_SENT[row.status] ? row.txHash : null,
    amount: row.sendAmount,
    asset: assetCode(row.sendAsset, 'stellar'),
    status: lower(row.status),
    createdAt: iso(row.createdAt),
  };
}

export interface ChainSwapRow {
  id: string;
  chain: string;
  network: string;
  sendAsset: string;
  sendAmount: string;
  status: SwapStatus;
  txHash: string | null;
  createdAt: Date;
}

/** A Solana or Monad swap: its hash exists only once the wallet signed. */
export function chainSwapActivity(row: ChainSwapRow): ExplorerActivity {
  return {
    id: row.id,
    product: 'swaps',
    kind: 'swap',
    network: explorerNetworkOf(row.chain, row.network),
    txHash: row.txHash,
    amount: row.sendAmount,
    // A mint or token contract otherwise: not a code.
    asset: assetCode(row.sendAsset, row.chain),
    status: lower(row.status),
    createdAt: iso(row.createdAt),
  };
}

export interface CrossChainSwapRow {
  id: string;
  network: string;
  originChain: string;
  originAsset: string;
  amountIn: string;
  depositTxHash: string | null;
  status: CrossChainSwapStatus;
  createdAt: Date;
}

/** Read from the origin leg: what the caller sent, on the network it sent it on. */
export function crossChainSwapActivity(
  row: CrossChainSwapRow,
): ExplorerActivity {
  return {
    id: row.id,
    product: 'swaps',
    kind: 'cross_chain_swap',
    network: explorerNetworkOf(row.originChain, row.network),
    txHash: row.depositTxHash,
    amount: row.amountIn,
    asset: assetCode(row.originAsset, row.originChain),
    status: lower(row.status),
    createdAt: iso(row.createdAt),
  };
}

export interface Usdt0TransferRow {
  id: string;
  network: string;
  amount: string;
  txHash: string;
  submittedAt: Date | null;
  status: Usdt0TransferStatus;
  createdAt: Date;
}

/** Stellar's side of the transfer; its hash, too, is known from the build. */
export function usdt0TransferActivity(row: Usdt0TransferRow): ExplorerActivity {
  return {
    id: row.id,
    product: 'bridge',
    kind: 'usdt0_transfer',
    network: explorerNetworkOf('stellar', row.network),
    txHash:
      row.submittedAt || row.status === Usdt0TransferStatus.DELIVERED
        ? row.txHash
        : null,
    amount: row.amount,
    asset: USDT0_ASSET_CODE,
    status: lower(row.status),
    createdAt: iso(row.createdAt),
  };
}

export interface PaymentIntentRow {
  id: string;
  kind: PaymentIntentKind;
  chain: string;
  network: string;
  amount: string | null;
  asset: string;
  txHash: string | null;
  status: PaymentIntentStatus;
  createdAt: Date;
}

/** A payment the account asked for, as the payee: a link anyone pays, or a `tx` request. */
export function paymentIntentActivity(row: PaymentIntentRow): ExplorerActivity {
  return {
    id: row.id,
    product: 'pay',
    kind:
      row.kind === PaymentIntentKind.PAY ? 'payment_link' : 'payment_request',
    network: explorerNetworkOf(row.chain, row.network),
    txHash: row.txHash,
    amount: row.amount,
    asset: assetCode(row.asset, row.chain),
    status: lower(row.status),
    createdAt: iso(row.createdAt),
  };
}

export interface LiquidityOperationRow {
  id: string;
  kind: LiquidityOperationKind;
  network: string;
  status: SwapStatus;
  txHash: string;
  createdAt: Date;
}

/**
 * A pool deposit or withdrawal. Two assets move, so neither is passed off as
 * THE amount: both stay null.
 */
export function liquidityActivity(
  row: LiquidityOperationRow,
): ExplorerActivity {
  return {
    id: row.id,
    product: 'liquidity',
    kind:
      row.kind === LiquidityOperationKind.DEPOSIT
        ? 'pool_deposit'
        : 'pool_withdraw',
    network: explorerNetworkOf('stellar', row.network),
    txHash: STELLAR_TX_SENT[row.status] ? row.txHash : null,
    amount: null,
    asset: null,
    status: lower(row.status),
    createdAt: iso(row.createdAt),
  };
}

/**
 * Registers the core's tables as explorer activity sources: Stellar swaps,
 * Solana and Monad swaps, cross-chain swaps, USDT0 transfers, payment intents
 * and liquidity operations. Each query is bounded by the consumer's
 * `(consumerId, createdAt)` index and `limit`.
 */
@Injectable()
export class ExplorerCoreActivity implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ExplorerActivitySources,
  ) {}

  onModuleInit(): void {
    for (const source of this.sources()) this.registry.register(source);
  }

  sources(): ExplorerActivitySource[] {
    const newest = (consumerId: string, limit: number) => ({
      where: { consumerId },
      orderBy: { createdAt: 'desc' as const },
      take: limit,
    });
    return [
      {
        key: 'swaps',
        recent: async (consumerId, limit) =>
          (
            await this.prisma.swap.findMany({
              ...newest(consumerId, limit),
              select: {
                id: true,
                network: true,
                sendAsset: true,
                sendAmount: true,
                status: true,
                txHash: true,
                createdAt: true,
              },
            })
          ).map(swapActivity),
      },
      {
        key: 'chain-swaps',
        recent: async (consumerId, limit) =>
          (
            await this.prisma.chainSwap.findMany({
              ...newest(consumerId, limit),
              select: {
                id: true,
                chain: true,
                network: true,
                sendAsset: true,
                sendAmount: true,
                status: true,
                txHash: true,
                createdAt: true,
              },
            })
          ).map(chainSwapActivity),
      },
      {
        key: 'cross-chain-swaps',
        recent: async (consumerId, limit) =>
          (
            await this.prisma.crossChainSwap.findMany({
              ...newest(consumerId, limit),
              select: {
                id: true,
                network: true,
                originChain: true,
                originAsset: true,
                amountIn: true,
                depositTxHash: true,
                status: true,
                createdAt: true,
              },
            })
          ).map(crossChainSwapActivity),
      },
      {
        key: 'usdt0-transfers',
        recent: async (consumerId, limit) =>
          (
            await this.prisma.usdt0Transfer.findMany({
              ...newest(consumerId, limit),
              select: {
                id: true,
                network: true,
                amount: true,
                txHash: true,
                submittedAt: true,
                status: true,
                createdAt: true,
              },
            })
          ).map(usdt0TransferActivity),
      },
      {
        key: 'payment-intents',
        recent: async (consumerId, limit) =>
          (
            await this.prisma.paymentIntent.findMany({
              ...newest(consumerId, limit),
              select: {
                id: true,
                kind: true,
                chain: true,
                network: true,
                amount: true,
                asset: true,
                txHash: true,
                status: true,
                createdAt: true,
              },
            })
          ).map(paymentIntentActivity),
      },
      {
        key: 'liquidity-operations',
        recent: async (consumerId, limit) =>
          (
            await this.prisma.liquidityPoolOperation.findMany({
              ...newest(consumerId, limit),
              select: {
                id: true,
                kind: true,
                network: true,
                status: true,
                txHash: true,
                createdAt: true,
              },
            })
          ).map(liquidityActivity),
      },
    ];
  }
}
