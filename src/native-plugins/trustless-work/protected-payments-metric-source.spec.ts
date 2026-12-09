import { ProtectedPaymentsMetricSource } from '@/native-plugins/trustless-work/protected-payments-metric-source';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import type { PrismaService } from '@/prisma/prisma.service';

describe('protected payments figures', () => {
  it('values only Circle USDC, by code and issuer, and completes released or resolved payments', async () => {
    const queries: { sql: string; values: unknown[] }[] = [];
    const prisma = {
      $queryRaw: jest.fn((sql: { sql: string; values: unknown[] }) => {
        queries.push(sql);
        return Promise.resolve([
          {
            day: '2026-10-01',
            network: 'public',
            kind: 'protected_payment',
            status: 'RELEASED',
            count: 1n,
            completed: true,
            usd: '40',
          },
        ]);
      }),
    };
    const source = new ProtectedPaymentsMetricSource(
      prisma as unknown as PrismaService,
      new PlatformMetricSources(),
    );
    const run = await source.collect('2026-10-01', '2026-10-01');
    expect(run.points).toContainEqual({
      day: '2026-10-01',
      metric: 'completed_usd',
      dimension: 'protected_payment',
      value: '40',
    });
    expect(queries[0].sql).toContain('"assetIssuer" =');
    expect(queries[0].values).toEqual(
      expect.arrayContaining(['RELEASED', 'RESOLVED']),
    );
  });
});
