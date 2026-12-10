import type { Prisma } from '@generated/prisma/client';
import {
  PlatformMetricsRepository,
  upsertSql,
} from '@/platform-metrics/platform-metrics.repository';
import type { PrismaService } from '@/prisma/prisma.service';

const point = (day: string, value: number | string, dimension = '') => ({
  day,
  metric: 'created',
  dimension,
  value,
});

describe('PlatformMetricsRepository', () => {
  describe('upsertSql', () => {
    it('replaces a stored day on conflict, so computing a day again changes nothing', () => {
      const sql = upsertSql('payments', [point('2026-01-01', 3)], 'replace');
      expect(sql.sql).toContain(
        'ON CONFLICT ("day", "source", "metric", "dimension")',
      );
      expect(sql.sql).toContain('"value" = EXCLUDED."value"');
      expect(sql.sql).not.toContain('"platform_metric_daily"."value" +');
      expect(sql.values).toEqual([
        '2026-01-01',
        'payments',
        'created',
        '',
        '3',
      ]);
      // The same rows give the same statement: a rerun writes the same values.
      const again = upsertSql('payments', [point('2026-01-01', 3)], 'replace');
      expect(again.sql).toBe(sql.sql);
      expect(again.values).toEqual(sql.values);
    });

    it('adds to the stored value in increment mode', () => {
      const sql = upsertSql('stellar_wallets', [point('2026-01-01', 1)], 'add');
      expect(sql.sql).toContain(
        '"value" = "platform_metric_daily"."value" + EXCLUDED."value"',
      );
    });
  });

  function repositoryWith(overrides: Record<string, unknown> = {}) {
    const statements: Prisma.Sql[] = [];
    const prisma = {
      $executeRaw: jest.fn((sql: Prisma.Sql) => {
        statements.push(sql);
        return Promise.resolve(1);
      }),
      $queryRaw: jest.fn().mockResolvedValue([]),
      ...overrides,
    };
    const repo = new PlatformMetricsRepository(
      prisma as unknown as PrismaService,
    );
    return { repo, prisma, statements };
  }

  it('merges duplicate points before writing: one row is never touched twice by one statement', async () => {
    const { repo, statements } = repositoryWith();
    await repo.upsert('events', [
      point('2026-01-01', 2, 'other'),
      point('2026-01-01', 3, 'other'),
    ]);
    expect(statements).toHaveLength(1);
    expect(statements[0].values).toEqual([
      '2026-01-01',
      'events',
      'created',
      'other',
      '5',
    ]);
  });

  it('writes nothing for no points', async () => {
    const { repo, statements } = repositoryWith();
    await repo.upsert('events', []);
    expect(statements).toHaveLength(0);
  });

  it('adds an increment only when its cursor moved from the expected one', async () => {
    const tx = {
      $executeRaw: jest
        .fn()
        // The cursor is no longer the expected one: another run committed it.
        .mockResolvedValueOnce(0),
    };
    const { repo } = repositoryWith({
      $transaction: (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    });
    const moved = await repo.commitIncrement(
      'stellar_wallets',
      'k',
      '100',
      { cursor: '200', through: '2026-01-02' },
      [point('2026-01-02', 1)],
    );
    expect(moved).toBe(false);
    // Only the cursor update ran: no figure was added.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('commits the cursor and the increment together', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    const { repo } = repositoryWith({
      $transaction: (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    });
    const moved = await repo.commitIncrement(
      'stellar_wallets',
      'k',
      null,
      { cursor: '200', through: '2026-01-02' },
      [point('2026-01-02', 1)],
    );
    expect(moved).toBe(true);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('claims the lease only when no unexpired one is held', async () => {
    const { repo, prisma } = repositoryWith();
    prisma.$queryRaw.mockResolvedValueOnce([{ claimed: 1 }]);
    await expect(repo.claimLease(new Date(), 60_000)).resolves.toBe(true);
    prisma.$queryRaw.mockResolvedValueOnce([]);
    await expect(repo.claimLease(new Date(), 60_000)).resolves.toBe(false);
  });
});
