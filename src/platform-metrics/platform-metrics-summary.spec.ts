import { parsePeriod, previousPeriod } from '@/platform-metrics/metric-day';
import {
  buildSummary,
  summaryFigures,
} from '@/platform-metrics/platform-metrics-summary';
import type { PeriodRow } from '@/platform-metrics/platform-metrics.repository';

const row = (
  source: string,
  metric: string,
  dimension: string,
  sum: string,
  extra: Partial<PeriodRow> = {},
): PeriodRow => ({
  source,
  metric,
  dimension,
  sum,
  max: sum,
  last: sum,
  days: 1,
  ...extra,
});

describe('platform metrics summary', () => {
  it('adds every source that values attempts into one volume, completed beside it', () => {
    const figures = summaryFigures([
      row('payments', 'attempted_usd', 'stellar', '100.005'),
      row('payments', 'attempted_usd', 'solana', '50'),
      row('payments', 'completed_usd', 'stellar', '60'),
      row('swaps', 'attempted_usd', 'dex', '0.1'),
      row('fiat_ramps', 'attempted_usd', 'payout', '1000'),
      row('fiat_ramps', 'completed_usd', 'payout', '999.99'),
      row('payments', 'unpriced', 'attempted', '3'),
    ]);
    expect(figures.volume.attemptedUsd).toBe('1150.11');
    expect(figures.volume.completedUsd).toBe('1059.99');
    expect(figures.volume.bySource.payments).toEqual({
      attemptedUsd: '150.01',
      completedUsd: '60.00',
    });
    expect(figures.volume.unpriced).toBe(3);
  });

  it('splits record counts by network and groups the sources, a new plugin under other', () => {
    const figures = summaryFigures([
      row('payments', 'created', 'public:stellar', '4'),
      row('payments', 'created', 'public:solana', '1'),
      row('payments', 'created', 'testnet:stellar', '9'),
      row('payments', 'completed', 'public:stellar', '2'),
      row('payments', 'by_status', 'public:stellar:SUCCEEDED', '2'),
      row('payments', 'by_status', 'public:solana:SUCCEEDED', '1'),
      row('swaps', 'created', 'public:dex', '3'),
      row('liquidity', 'created', 'public:deposit', '2'),
      row('p2p_ramps', 'created', 'public:buy', '5'),
      row('future_plugin', 'created', 'public:thing', '7'),
    ]);
    expect(figures.activity.payments.created).toEqual({
      public: 5,
      testnet: 9,
    });
    expect(figures.activity.payments.byStatus).toEqual({
      'public:SUCCEEDED': 3,
    });
    expect(figures.activity.swaps.created).toEqual({ public: 5 });
    expect(figures.activity.ramps.created).toEqual({ public: 5 });
    expect(figures.activity.other.created).toEqual({ public: 7 });
    expect(figures.activity.checkoutSessions.created).toEqual({});
  });

  it('reports distinct daily figures as an average and a peak, gauges as the last day', () => {
    const figures = summaryFigures([
      row('stellar_wallets', 'active_wallets', '', '30', {
        max: '12',
        days: 10,
      }),
      row('api', 'consumers', '', '7', { max: '4', days: 2 }),
      row('wallets', 'accounts_total', '', '9999', { last: '120' }),
      row('stellar_wallets', 'usd_moved', '', '12.344'),
      row('stellar_wallets', 'moved_amount', 'XLM', '100.1234567'),
    ]);
    expect(figures.onChain.activeWallets).toEqual({
      dailyAverage: 3,
      peak: 12,
      days: 10,
    });
    expect(figures.api.consumers.dailyAverage).toBe(3.5);
    expect(figures.wallets.accountsTotal).toBe(120);
    expect(figures.onChain.usdMoved).toBe('12.34');
    expect(figures.onChain.movedByAsset).toEqual({ XLM: '100.1234567' });
  });

  it('sums web traffic and package downloads per zone and package', () => {
    const figures = summaryFigures([
      row('web', 'requests', 'cosmospay.lat', '100'),
      row('web', 'requests', 'cosmosapp.lat', '50'),
      row('web', 'visits', 'cosmospay.lat', '20'),
      row('web', 'unique_visitors', 'cosmospay.lat', '40', {
        max: '9',
        days: 4,
      }),
      row('web', 'unique_visitors', 'cosmosapp.lat', '8', {
        max: '3',
        days: 4,
      }),
      row('packages', 'downloads', '@cosmosapp/pay_sdk', '300'),
    ]);
    expect(figures.webTraffic.requests).toBe(150);
    expect(figures.webTraffic.byZone['cosmospay.lat']).toEqual({
      requests: 100,
      pageViews: 0,
      visits: 20,
    });
    expect(figures.webTraffic.uniqueVisitors).toEqual({
      dailyAverage: 12,
      peak: 9,
      days: 4,
    });
    expect(figures.packageDownloads).toEqual({
      downloads: 300,
      byPackage: { '@cosmosapp/pay_sdk': 300 },
    });
  });

  it('puts the previous period beside the current one', () => {
    const period = parsePeriod('2026-01')!;
    const summary = buildSummary({
      period,
      previous: previousPeriod(period),
      rows: [row('payments', 'attempted_usd', 'stellar', '10')],
      previousRows: [row('payments', 'attempted_usd', 'stellar', '4')],
      coverage: {},
    });
    expect(summary.previousPeriod).toBe('2025-12');
    expect(summary.current.volume.attemptedUsd).toBe('10.00');
    expect(summary.previous.volume.attemptedUsd).toBe('4.00');
    expect(summary.frozen).toBe(false);
  });
});
