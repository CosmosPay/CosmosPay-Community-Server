import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import {
  runningTotals,
  WalletsMetricSource,
} from '@/platform-metrics/sources/wallets.source';
import type { PrismaService } from '@/prisma/prisma.service';

describe('wallet figures', () => {
  it('keeps a total for every day, quiet ones included', () => {
    expect(
      runningTotals(
        'accounts_total',
        10,
        [
          { day: '2026-02-01', dimension: 'cosmos:EMAIL:stellar', count: 2n },
          { day: '2026-02-01', dimension: 'app:GOOGLE:stellar', count: 1n },
          { day: '2026-02-03', dimension: 'cosmos:EMAIL:stellar', count: 4n },
        ],
        '2026-02-01',
        '2026-02-03',
      ).map((p) => p.value),
    ).toEqual([13, 13, 17]);
  });

  it('never names an app in a figure: every isolated app is the realm `app`', async () => {
    const queries: string[] = [];
    const prisma = {
      $queryRaw: jest.fn((sql: { sql: string }) => {
        queries.push(sql.sql);
        return Promise.resolve(
          sql.sql.includes('COUNT(*) AS "count" FROM') ? [{ count: 0n }] : [],
        );
      }),
    };
    const source = new WalletsMetricSource(
      prisma as unknown as PrismaService,
      new PlatformMetricSources(),
    );
    const run = await source.collect('2026-02-01', '2026-02-02');
    const accounts = queries.find((q) => q.includes('"wallet_account"'));
    expect(accounts).toContain(`THEN 'cosmos' ELSE 'app' END`);
    expect(
      run.points.filter((p) => p.metric === 'accounts_total'),
    ).toHaveLength(2);
  });
});
