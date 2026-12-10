import { Injectable } from '@nestjs/common';
import type { UsdPricer } from '@/analytics/usd-prices';
import { NearIntentsClient } from '@/near-intents/near-intents.client';
import { earlierDay } from '@/platform-metrics/metric-day';
import { metricPricer } from '@/platform-metrics/metric-valuation';
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';

/** The pricers of a run of days, and the last day they can price. */
export interface DayPricers {
  /**
   * The last day with stored prices: a source that values amounts computes no
   * further, so a day is never finalized without its coin prices.
   */
  through: string | null;
  /** The mainnet pricer of `day` (stablecoins at 1, coins at that day's price). */
  pricerFor(day: string): UsdPricer;
}

/**
 * Builds each day's pricer from the market's token list (which token is which,
 * by contract) and the prices the `prices` source stored for that day. Throws
 * when the token list cannot be read: a source that values amounts then fails
 * this run and is asked again on the next one, rather than storing figures
 * with no USD in them.
 */
@Injectable()
export class MetricValuationService {
  constructor(
    private readonly nearIntents: NearIntentsClient,
    private readonly repository: PlatformMetricsRepository,
  ) {}

  async pricers(from: string, to: string): Promise<DayPricers> {
    const [tokens, pricesThrough] = await Promise.all([
      this.nearIntents.tokens(),
      this.repository.sourceThrough(METRIC_SOURCE.prices),
    ]);
    const prices = await this.repository.dayPrices(
      METRIC_SOURCE.prices,
      from,
      to,
    );
    const cache = new Map<string, UsdPricer>();
    return {
      through: pricesThrough === null ? null : earlierDay(pricesThrough, to),
      pricerFor: (day) => {
        let pricer = cache.get(day);
        if (!pricer) {
          pricer = metricPricer(tokens, prices.get(day) ?? {});
          cache.set(day, pricer);
        }
        return pricer;
      },
    };
  }
}
