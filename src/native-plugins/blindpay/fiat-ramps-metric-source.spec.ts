import {
  FiatRampsMetricSource,
  minorUnitsToDollars,
} from '@/native-plugins/blindpay/fiat-ramps-metric-source';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import type { PrismaService } from '@/prisma/prisma.service';

describe('fiat ramps figures', () => {
  it("reads the partner's minor units as dollars, exactly", () => {
    expect(minorUnitsToDollars('12345')).toBe('123.45');
    expect(minorUnitsToDollars('5')).toBe('0.05');
    expect(minorUnitsToDollars('100')).toBe('1.00');
    expect(minorUnitsToDollars('0')).toBe('0.00');
    expect(minorUnitsToDollars(null)).toBeNull();
    expect(minorUnitsToDollars('1.5')).toBeNull();
  });

  it('values a mainnet payout in dollars and registers under its own key', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          day: '2026-08-01',
          network: 'public',
          kind: 'payout',
          status: 'completed',
          count: 2n,
          completed: true,
          minor: '250000',
        },
        {
          day: '2026-08-01',
          network: 'testnet',
          kind: 'payin',
          status: 'pending',
          count: 1n,
          completed: false,
          minor: '999',
        },
      ]),
    };
    const registry = new PlatformMetricSources();
    const source = new FiatRampsMetricSource(
      prisma as unknown as PrismaService,
      registry,
    );
    source.onModuleInit();
    expect(registry.list().map((s) => s.key)).toEqual(['fiat_ramps']);
    const run = await source.collect('2026-08-01', '2026-08-01');
    expect(run.points).toContainEqual({
      day: '2026-08-01',
      metric: 'completed_usd',
      dimension: 'payout',
      value: '2500.00',
    });
    // The test network is counted, never valued.
    expect(
      run.points
        .filter((p) => p.metric.endsWith('_usd'))
        .map((p) => p.dimension),
    ).toEqual(['payout', 'payout']);
  });
});
