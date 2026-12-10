import { USDC_ISSUER } from '@/cctp/cctp.constants';
import { metricPricer } from '@/platform-metrics/metric-valuation';
import type { MetricValuationService } from '@/platform-metrics/metric-valuation.service';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import {
  paymentPoints,
  PaymentsMetricSource,
  type PaymentGroupRow,
} from '@/platform-metrics/sources/payments.source';
import type { PrismaService } from '@/prisma/prisma.service';

const pricers = { pricerFor: () => metricPricer([], { XLM: 0.5 }) };

const row = (over: Partial<PaymentGroupRow>): PaymentGroupRow => ({
  day: '2026-03-01',
  network: 'public',
  chain: 'stellar',
  status: null,
  asset: 'USDC',
  issuer: USDC_ISSUER,
  count: 1n,
  amount: '10',
  ...over,
});

const find = (
  points: ReturnType<typeof paymentPoints>,
  metric: string,
  dimension: string,
) => points.find((p) => p.metric === metric && p.dimension === dimension);

describe('payment intent figures', () => {
  it('counts every attempt as volume, and the succeeded ones as completed on the day they settled', () => {
    const points = paymentPoints(
      [
        row({ count: 3n, amount: '30' }),
        row({ asset: 'XLM', issuer: null, count: 1n, amount: '100' }),
      ],
      [
        row({
          day: '2026-03-04',
          status: 'SUCCEEDED',
          count: 2n,
          amount: '20',
        }),
        row({ day: '2026-03-05', status: 'EXPIRED', count: 1n, amount: '10' }),
      ],
      pricers,
    );
    expect(find(points, 'created', 'public:stellar')).toBeDefined();
    const attempted = points.filter((p) => p.metric === 'attempted_usd');
    // 30 USDC at 1 + 100 XLM at 0.5.
    expect(attempted.reduce((s, p) => s + Number(p.value), 0)).toBe(80);
    expect(find(points, 'completed', 'public:stellar')).toEqual({
      day: '2026-03-04',
      metric: 'completed',
      dimension: 'public:stellar',
      value: 2,
    });
    expect(find(points, 'completed_usd', 'stellar')?.value).toBe('20');
    expect(find(points, 'by_status', 'public:stellar:EXPIRED')?.day).toBe(
      '2026-03-05',
    );
    // An expired link is an attempt, never completed volume.
    expect(
      points.filter(
        (p) => p.metric === 'completed_usd' && p.day === '2026-03-05',
      ),
    ).toHaveLength(0);
  });

  it('stores test-network amounts but never values them', () => {
    const points = paymentPoints(
      [row({ network: 'testnet', amount: '1000' })],
      [],
      pricers,
    );
    expect(
      find(points, 'attempted_amount', 'testnet:stellar:USDC')?.value,
    ).toBe('1000');
    expect(points.some((p) => p.metric.endsWith('_usd'))).toBe(false);
  });

  it('counts an amount no price covers as unpriced, under a label that names no look-alike', () => {
    const points = paymentPoints(
      [row({ issuer: 'GFAKE', amount: '5' })],
      [],
      pricers,
    );
    expect(
      find(points, 'attempted_amount', 'public:stellar:other'),
    ).toBeDefined();
    expect(find(points, 'unpriced', 'attempted')?.value).toBe(1);
    expect(find(points, 'attempted_usd', 'stellar')?.value).toBe('0');
  });

  it('counts a link without an amount, adding none', () => {
    const points = paymentPoints([row({ amount: null })], [], pricers);
    expect(find(points, 'created', 'public:stellar')?.value).toBe(1);
    expect(points.some((p) => p.metric === 'attempted_amount')).toBe(false);
  });

  it('computes nothing past the last day with stored prices', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const valuation = {
      pricers: jest
        .fn()
        .mockResolvedValue({ through: null, pricerFor: () => null }),
    };
    const source = new PaymentsMetricSource(
      prisma as unknown as PrismaService,
      valuation as unknown as MetricValuationService,
      new PlatformMetricSources(),
    );
    await expect(source.collect('2026-03-01', '2026-03-07')).resolves.toEqual({
      points: [],
      completedThrough: '2026-02-28',
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();

    valuation.pricers.mockResolvedValue({ through: '2026-03-03', ...pricers });
    const run = await source.collect('2026-03-01', '2026-03-07');
    expect(run.completedThrough).toBe('2026-03-03');
  });
});
