import { P2pRampsMetricSource } from '@/native-plugins/eldorado/p2p-ramps-metric-source';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import type { PrismaService } from '@/prisma/prisma.service';

describe('P2P ramps figures', () => {
  it('counts purchases and sales by side and status, valuing the dollar token side', async () => {
    const queries: string[] = [];
    const prisma = {
      $queryRaw: jest.fn((sql: { sql: string }) => {
        queries.push(sql.sql);
        return Promise.resolve([
          {
            day: '2026-09-01',
            network: 'public',
            kind: 'buy',
            status: 'COMPLETED',
            count: 3n,
            completed: true,
            usd: '75.5',
          },
        ]);
      }),
    };
    const source = new P2pRampsMetricSource(
      prisma as unknown as PrismaService,
      new PlatformMetricSources(),
    );
    const run = await source.collect('2026-09-01', '2026-09-01');
    expect(source.key).toBe('p2p_ramps');
    expect(run.points).toContainEqual({
      day: '2026-09-01',
      metric: 'completed',
      dimension: 'public:buy',
      value: 3,
    });
    expect(run.points).toContainEqual({
      day: '2026-09-01',
      metric: 'attempted_usd',
      dimension: 'buy',
      value: '75.5',
    });
    // A purchase's amount is local money: only the token side is summed.
    expect(queries[0]).toContain(`WHEN "side" = 'sell' THEN "amount"`);
    expect(queries[0]).toContain('"deliveredAmount"');
  });
});
