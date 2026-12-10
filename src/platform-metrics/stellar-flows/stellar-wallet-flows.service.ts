import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StrKey } from '@stellar/stellar-sdk';
import { Prisma } from '@generated/prisma/client';
import type { AppConfig } from '@/config/configuration';
import { addDays, dayOf } from '@/platform-metrics/metric-day';
import { sleep } from '@/platform-metrics/metric-sleep';
import {
  METRIC_SOURCE,
  PLATFORM_METRICS_START_DAY,
  STELLAR_FLOWS_PAGE_DELAY_MS,
  STELLAR_FLOWS_PAGE_LIMIT,
  STELLAR_FLOWS_RETRY_DELAYS_MS,
  STELLAR_FLOWS_START_LEDGER,
} from '@/platform-metrics/platform-metrics.constants';
import {
  PlatformMetricsRepository,
  type ScanCursor,
} from '@/platform-metrics/platform-metrics.repository';
import {
  memberDayPoints,
  type HorizonOperation,
} from '@/platform-metrics/stellar-flows/stellar-flows';
import { PrismaService } from '@/prisma/prisma.service';
import { horizonStatus, isHorizonNotFound } from '@/stellar/horizon-errors';
import { StellarService } from '@/stellar/stellar.service';

/** The paging token before the first operation of 2026 (an operation id is `ledger << 32` and up). */
export const STELLAR_FLOWS_START_CURSOR = (
  STELLAR_FLOWS_START_LEDGER << 32n
).toString();

/** How a run went, in totals only: never an address. */
export interface FlowsRun {
  wallets: number;
  scanned: number;
  pages: number;
  /** Every wallet reached the frontier: the source's day is complete. */
  complete: boolean;
}

/** One wallet's scan ended: through the frontier, out of budget, or another run moved its cursor. */
type ScanEnd = 'done' | 'budget' | 'conflict';

interface RunState {
  frontier: string;
  members: Set<string>;
  cursors: Map<string, ScanCursor>;
  xlmPrices: Map<string, Record<string, number>>;
  pagesLeft: number;
  pagesRead: number;
}

/**
 * The value Cosmos wallets move on Stellar mainnet, day by day, read from each
 * wallet's operations on Horizon (`/accounts/{id}/operations`, oldest first).
 *
 * The set is every Stellar address of a wallet account and every proven
 * Stellar address of one (`wallet_account_address`), the swap fee wallet, and
 * `PLATFORM_METRICS_STELLAR_WALLETS`. Each wallet has its own cursor (keyed by
 * the SHA-256 of its address: the table never holds one), so the scan is
 * incremental, a wallet added later is backfilled from 2026, and a transfer
 * between two wallets of the set counts once (`memberDayPoints`).
 *
 * Gentle with Horizon: one call at a time with a pause between calls, retries
 * on 429 and 5xx, and a page budget per run checked only between days, so a
 * wallet's day is always read whole and committed with its cursor in one
 * transaction: a rerun can never count it twice.
 */
@Injectable()
export class StellarWalletFlowsService {
  private readonly logger = new Logger(StellarWalletFlowsService.name);
  readonly key = METRIC_SOURCE.stellarWallets;

  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: PlatformMetricsRepository,
    private readonly stellar: StellarService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /**
   * Scans every wallet through `frontier` (a day already over, with XLM's
   * price stored), within `pageBudget` Horizon pages.
   */
  async advance(frontier: string, pageBudget: number): Promise<FlowsRun> {
    const members = await this.members();
    const state: RunState = {
      frontier,
      members,
      cursors: await this.repository.cursors(this.key),
      xlmPrices: await this.repository.dayPrices(
        METRIC_SOURCE.prices,
        PLATFORM_METRICS_START_DAY,
        frontier,
      ),
      pagesLeft: pageBudget,
      pagesRead: 0,
    };

    let scanned = 0;
    let stopped = false;
    const ordered = [...members]
      .map((address) => ({ address, key: walletKey(address) }))
      .sort((a, b) => a.key.localeCompare(b.key));
    for (const { address, key } of ordered) {
      const cursor = state.cursors.get(key);
      if (cursor?.through && cursor.through >= frontier) continue;
      if (state.pagesLeft <= 0) {
        stopped = true;
        break;
      }
      scanned += 1;
      const end = await this.scan(address, key, state);
      if (end !== 'done') {
        stopped = true;
        if (end === 'budget') break;
      }
    }

    const complete =
      !stopped &&
      ordered.every(
        ({ key }) => (state.cursors.get(key)?.through ?? '') >= frontier,
      );
    if (complete) await this.repository.setSourceThrough(this.key, frontier);
    return {
      wallets: members.size,
      scanned,
      pages: state.pagesRead,
      complete,
    };
  }

  /** The Stellar addresses of the set, deduplicated. */
  private async members(): Promise<Set<string>> {
    const rows = await this.prisma.$queryRaw<{ address: string }[]>(Prisma.sql`
      SELECT "stellarAddress" AS "address" FROM "wallet_account" WHERE "chain" = 'stellar'
      UNION
      SELECT "address" FROM "wallet_account_address" WHERE "chain" = 'stellar'`);
    const feeWallet = this.config
      .get('stellar', { infer: true })
      .swap.feeWallet.trim();
    const extra = this.config.get('platformMetrics', {
      infer: true,
    }).stellarWallets;
    return new Set(
      [...rows.map((r) => r.address), feeWallet, ...extra].filter((a) =>
        StrKey.isValidEd25519PublicKey(a),
      ),
    );
  }

  /** Reads one wallet from its cursor to the frontier, committing day by day. */
  private async scan(
    member: string,
    key: string,
    state: RunState,
  ): Promise<ScanEnd> {
    let expected = state.cursors.get(key)?.cursor ?? null;
    let fetchFrom = expected ?? STELLAR_FLOWS_START_CURSOR;
    let opsDay: string | null = null;
    let dayOps: HorizonOperation[] = [];

    const commit = async (through: string): Promise<boolean> => {
      const last = dayOps[dayOps.length - 1];
      const next: ScanCursor = {
        cursor: last
          ? last.paging_token
          : (expected ?? STELLAR_FLOWS_START_CURSOR),
        through,
      };
      const points =
        opsDay === null
          ? []
          : memberDayPoints(dayOps, {
              member,
              day: opsDay,
              inSet: (address) => state.members.has(address),
              scannedPast: (address, token) =>
                scannedPast(state.cursors, address, token),
              xlmPrice: state.xlmPrices.get(opsDay)?.XLM ?? null,
            });
      const moved = await this.repository.commitIncrement(
        this.key,
        key,
        expected,
        next,
        points,
      );
      if (!moved) return false;
      expected = next.cursor;
      state.cursors.set(key, next);
      opsDay = null;
      dayOps = [];
      return true;
    };

    for (;;) {
      if (state.pagesLeft <= 0 && opsDay === null) return 'budget';
      const records = await this.page(member, fetchFrom);
      state.pagesLeft -= 1;
      state.pagesRead += 1;
      for (const op of records) {
        const day = dayOf(new Date(op.created_at));
        if (day > state.frontier) {
          return (await commit(state.frontier)) ? 'done' : 'conflict';
        }
        if (opsDay !== null && day !== opsDay) {
          if (!(await commit(addDays(day, -1)))) return 'conflict';
          // Between days is the only place a run stops: the rest of this page
          // is read again next run, from the cursor just committed.
          if (state.pagesLeft <= 0) return 'budget';
        }
        opsDay = day;
        dayOps.push(op);
      }
      if (records.length < STELLAR_FLOWS_PAGE_LIMIT) {
        return (await commit(state.frontier)) ? 'done' : 'conflict';
      }
      fetchFrom = records[records.length - 1].paging_token;
    }
  }

  /** One page of a wallet's successful operations after `cursor`; none for an account Horizon does not know. */
  private async page(
    member: string,
    cursor: string,
  ): Promise<HorizonOperation[]> {
    await sleep(STELLAR_FLOWS_PAGE_DELAY_MS);
    for (let attempt = 0; ; attempt += 1) {
      try {
        const page = await this.stellar
          .server('public')
          .operations()
          .forAccount(member)
          .cursor(cursor)
          .order('asc')
          .limit(STELLAR_FLOWS_PAGE_LIMIT)
          .includeFailed(false)
          .call();
        return page.records;
      } catch (err) {
        if (isHorizonNotFound(err)) return [];
        const status = horizonStatus(err);
        const retryable =
          status === undefined || status === 429 || status >= 500;
        const delay = STELLAR_FLOWS_RETRY_DELAYS_MS[attempt];
        if (!retryable || delay === undefined) throw err;
        await sleep(delay);
      }
    }
  }
}

/** The cursor key of a wallet: its address never reaches the table. */
export function walletKey(address: string): string {
  return createHash('sha256').update(address).digest('hex');
}

/** Whether `address`'s own scan already read past `token`, member or not anymore. */
export function scannedPast(
  cursors: ReadonlyMap<string, ScanCursor>,
  address: string,
  token: bigint,
): boolean {
  const cursor = cursors.get(walletKey(address))?.cursor;
  return (
    cursor !== undefined && /^\d+$/.test(cursor) && BigInt(cursor) >= token
  );
}
