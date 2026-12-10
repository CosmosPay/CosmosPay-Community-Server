import type { NearIntentsClient } from '@/near-intents/near-intents.client';
import { addDays, dayOf, dayStart } from '@/platform-metrics/metric-day';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import {
  PricesMetricSource,
  referencePricePoints,
  xlmPricePoints,
} from '@/platform-metrics/sources/prices.source';
import type { StellarService } from '@/stellar/stellar.service';

const bucket = (day: string, avg: string) => ({
  timestamp: dayStart(day).getTime(),
  avg,
});

describe('daily prices', () => {
  it("takes each day's volume-weighted average and carries the last one over a day with no trade", () => {
    const points = xlmPricePoints(
      [
        bucket('2025-12-30', '0.20'),
        bucket('2026-01-01', '0.21'),
        bucket('2026-01-03', '0.23'),
      ],
      '2025-12-31',
      '2026-01-03',
    );
    expect(points.map((p) => [p.day, p.value])).toEqual([
      ['2025-12-31', '0.20'],
      ['2026-01-01', '0.21'],
      ['2026-01-02', '0.21'],
      ['2026-01-03', '0.23'],
    ]);
  });

  it('gives no price before the first known one', () => {
    expect(
      xlmPricePoints([bucket('2026-01-02', '0.2')], '2026-01-01', '2026-01-02'),
    ).toEqual([
      { day: '2026-01-02', metric: 'usd', dimension: 'XLM', value: '0.2' },
    ]);
  });

  it("reads each coin from its home chain's listing, never a rollup's or a token's", () => {
    const points = referencePricePoints(
      [
        {
          assetId: 'a',
          decimals: 18,
          blockchain: 'arb',
          symbol: 'ETH',
          price: 1,
        },
        {
          assetId: 'b',
          decimals: 18,
          blockchain: 'eth',
          symbol: 'ETH',
          price: 3000,
        },
        {
          assetId: 'c',
          decimals: 8,
          blockchain: 'eth',
          symbol: 'BTC',
          contractAddress: '0xwbtc',
          price: 1,
        },
        {
          assetId: 'd',
          decimals: 9,
          blockchain: 'sol',
          symbol: 'SOL',
          price: 0,
        },
      ],
      '2026-12-07',
    );
    expect(points).toEqual([
      {
        day: '2026-12-07',
        metric: 'usd',
        dimension: 'ETH',
        value: '3000.00000000',
      },
    ]);
  });

  it('pages through Horizon and adds the reference prices for the day just ended only', async () => {
    const yesterday = addDays(dayOf(new Date()), -1);
    const second = { records: [bucket(yesterday, '0.3')], next: jest.fn() };
    const first = {
      records: Array.from({ length: 200 }, (_, i) =>
        bucket(addDays(yesterday, -200 + i), '0.29'),
      ),
      next: jest.fn().mockResolvedValue(second),
    };
    const call = jest.fn().mockResolvedValue(first);
    const builder = { order: () => builder, limit: () => builder, call };
    const stellar = {
      server: () => ({ tradeAggregation: jest.fn(() => builder) }),
    };
    const near = {
      tokens: jest.fn().mockResolvedValue([
        {
          assetId: 's',
          decimals: 9,
          blockchain: 'sol',
          symbol: 'SOL',
          price: 150,
        },
      ]),
    };
    const source = new PricesMetricSource(
      stellar as unknown as StellarService,
      near as unknown as NearIntentsClient,
      new PlatformMetricSources(),
    );
    const run = await source.collect(addDays(yesterday, -1), yesterday);
    expect(first.next).toHaveBeenCalled();
    expect(run.completedThrough).toBe(yesterday);
    expect(run.points).toContainEqual({
      day: yesterday,
      metric: 'usd',
      dimension: 'XLM',
      value: '0.3',
    });
    expect(run.points).toContainEqual({
      day: yesterday,
      metric: 'usd',
      dimension: 'SOL',
      value: '150.00000000',
    });

    // A backfill of older days asks the reference list nothing.
    near.tokens.mockClear();
    await source.collect('2026-01-01', '2026-01-02');
    expect(near.tokens).not.toHaveBeenCalled();
  });
});
