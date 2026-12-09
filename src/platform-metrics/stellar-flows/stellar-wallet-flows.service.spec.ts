import type { ConfigService } from '@nestjs/config';
import { Keypair } from '@stellar/stellar-sdk';
import { USDC_ISSUER } from '@/cctp/cctp.constants';
import type { AppConfig } from '@/config/configuration';
import type { MetricPoint } from '@/platform-metrics/platform-metric-sources';
import type {
  PlatformMetricsRepository,
  ScanCursor,
} from '@/platform-metrics/platform-metrics.repository';
import type { HorizonOperation } from '@/platform-metrics/stellar-flows/stellar-flows';
import {
  StellarWalletFlowsService,
  STELLAR_FLOWS_START_CURSOR,
  walletKey,
} from '@/platform-metrics/stellar-flows/stellar-wallet-flows.service';
import type { PrismaService } from '@/prisma/prisma.service';
import type { StellarService } from '@/stellar/stellar.service';

jest.mock('@/platform-metrics/metric-sleep', () => ({
  sleep: jest.fn().mockResolvedValue(undefined),
}));

// Real account keys: the set drops anything that is not one.
const A = Keypair.random().publicKey();
const B = Keypair.random().publicKey();
const OUTSIDER = Keypair.random().publicKey();

/** An error the way the SDK throws one: the HTTP answer under `response`. */
function horizonError(status: number): Error {
  return Object.assign(new Error(`Request failed with status ${status}`), {
    response: { status },
  });
}

/** A Horizon of a few accounts' operations, oldest first, paged like the real one. */
class FakeHorizon {
  readonly calls: { account: string; cursor: string }[] = [];
  failures: Error[] = [];

  constructor(private readonly ops: Record<string, HorizonOperation[]>) {}

  server() {
    return {
      operations: () => {
        const q = { account: '', cursor: '', limit: 200 };
        const builder = {
          forAccount: (a: string) => ((q.account = a), builder),
          cursor: (c: string) => ((q.cursor = c), builder),
          order: () => builder,
          limit: (n: number) => ((q.limit = n), builder),
          includeFailed: () => builder,
          call: () => {
            this.calls.push({ account: q.account, cursor: q.cursor });
            const failure = this.failures.shift();
            if (failure) return Promise.reject(failure);
            const records = (this.ops[q.account] ?? [])
              .filter((o) => BigInt(o.paging_token) > BigInt(q.cursor))
              .slice(0, q.limit);
            return Promise.resolve({ records });
          },
        };
        return builder;
      },
    };
  }
}

/** The repository's cursors and figures in memory, with its compare-and-set. */
class MemoryRepository {
  readonly cursorRows = new Map<string, ScanCursor>();
  readonly figures = new Map<string, number>();
  sourceThrough: string | null = null;

  cursors(): Promise<Map<string, ScanCursor>> {
    return Promise.resolve(new Map(this.cursorRows));
  }
  dayPrices(): Promise<Map<string, Record<string, number>>> {
    return Promise.resolve(new Map([['2026-04-01', { XLM: 0.5 }]]));
  }
  setSourceThrough(_source: string, day: string): Promise<void> {
    this.sourceThrough = day;
    return Promise.resolve();
  }
  commitIncrement(
    _source: string,
    key: string,
    expected: string | null,
    next: ScanCursor,
    points: MetricPoint[],
  ): Promise<boolean> {
    const current = this.cursorRows.get(key);
    if ((current?.cursor ?? null) !== expected) return Promise.resolve(false);
    this.cursorRows.set(key, next);
    for (const p of points) {
      const k = `${p.day}|${p.metric}|${p.dimension}`;
      this.figures.set(k, (this.figures.get(k) ?? 0) + Number(p.value));
    }
    return Promise.resolve(true);
  }
  figure(day: string, metric: string, dimension = ''): number {
    return this.figures.get(`${day}|${metric}|${dimension}`) ?? 0;
  }
}

let seq = 1n;
function payment(
  day: string,
  from: string,
  to: string,
  amount: string,
): HorizonOperation {
  const id = String((60_559_444n << 32n) + seq++ * 4096n);
  return {
    id,
    paging_token: id,
    type: 'payment',
    created_at: `${day}T10:00:00Z`,
    transaction_successful: true,
    from,
    to,
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    amount,
  };
}

function setup(
  ops: Record<string, HorizonOperation[]>,
  members: string[] = [A, B],
) {
  const horizon = new FakeHorizon(ops);
  const repository = new MemoryRepository();
  const prisma = {
    $queryRaw: jest
      .fn()
      .mockResolvedValue(members.map((address) => ({ address }))),
  };
  const config = {
    get: (key: string) =>
      key === 'stellar'
        ? { swap: { feeWallet: '' } }
        : { stellarWallets: [] as string[] },
  } as unknown as ConfigService<AppConfig, true>;
  const service = new StellarWalletFlowsService(
    prisma as unknown as PrismaService,
    repository as unknown as PlatformMetricsRepository,
    horizon as unknown as StellarService,
    config,
  );
  return { service, horizon, repository };
}

describe('StellarWalletFlowsService', () => {
  it('counts a transfer between two Cosmos wallets once, whichever is scanned first', async () => {
    const between = payment('2026-04-01', A, B, '50');
    const { service, repository } = setup({ [A]: [between], [B]: [between] });
    const run = await service.advance('2026-04-01', 100);
    expect(run.complete).toBe(true);
    expect(repository.figure('2026-04-01', 'usd_moved')).toBe(50);
    expect(repository.figure('2026-04-01', 'transfers')).toBe(1);
    // Both took part: A sent, B received a valued amount.
    expect(repository.figure('2026-04-01', 'active_wallets')).toBe(2);
    expect(repository.sourceThrough).toBe('2026-04-01');
  });

  it('is safe to run again: nothing past the cursors is counted twice', async () => {
    const ops = { [A]: [payment('2026-04-01', A, OUTSIDER, '10')] };
    const { service, repository } = setup(ops, [A]);
    await service.advance('2026-04-01', 100);
    await service.advance('2026-04-01', 100);
    await service.advance('2026-04-02', 100);
    expect(repository.figure('2026-04-01', 'usd_moved')).toBe(10);
  });

  it('never stores an address: cursors are keyed by its hash', async () => {
    const { service, repository } = setup(
      { [A]: [payment('2026-04-01', A, OUTSIDER, '1')] },
      [A],
    );
    await service.advance('2026-04-01', 100);
    expect([...repository.cursorRows.keys()]).toEqual([walletKey(A)]);
    expect(walletKey(A)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not count a day past the frontier and leaves it for the next run', async () => {
    const ops = {
      [A]: [
        payment('2026-04-01', A, OUTSIDER, '10'),
        payment('2026-04-02', A, OUTSIDER, '20'),
      ],
    };
    const { service, repository } = setup(ops, [A]);
    await service.advance('2026-04-01', 100);
    expect(repository.figure('2026-04-02', 'usd_moved')).toBe(0);
    await service.advance('2026-04-02', 100);
    expect(repository.figure('2026-04-02', 'transfers')).toBe(1);
  });

  it('stops between days when the page budget runs out, and resumes from the committed cursor', async () => {
    const days = ['2026-04-01', '2026-04-02', '2026-04-03'];
    const ops = {
      [A]: days.flatMap((day) =>
        Array.from({ length: 150 }, () => payment(day, A, OUTSIDER, '1')),
      ),
    };
    const { service, repository } = setup(ops, [A]);
    const first = await service.advance('2026-04-03', 1);
    expect(first.complete).toBe(false);
    // The first page held all of day 1 and part of day 2: only day 1 committed.
    expect(repository.figure('2026-04-01', 'transfers')).toBe(150);
    expect(repository.figure('2026-04-02', 'transfers')).toBe(0);
    const second = await service.advance('2026-04-03', 100);
    expect(second.complete).toBe(true);
    for (const day of days) {
      expect(repository.figure(day, 'transfers')).toBe(150);
    }
  });

  it('starts a new wallet at 2026 and retries Horizon on 429', async () => {
    const { service, horizon } = setup(
      { [A]: [payment('2026-04-01', A, OUTSIDER, '1')] },
      [A],
    );
    horizon.failures.push(horizonError(429));
    const run = await service.advance('2026-04-01', 100);
    expect(run.complete).toBe(true);
    expect(horizon.calls[0].cursor).toBe(STELLAR_FLOWS_START_CURSOR);
    expect(horizon.calls).toHaveLength(2);
  });

  it('treats an account Horizon does not know as one with no operations', async () => {
    const { service, horizon, repository } = setup({}, [A]);
    horizon.failures.push(horizonError(404));
    const run = await service.advance('2026-04-01', 100);
    expect(run.complete).toBe(true);
    expect(repository.cursorRows.get(walletKey(A))).toEqual({
      cursor: STELLAR_FLOWS_START_CURSOR,
      through: '2026-04-01',
    });
  });
});
