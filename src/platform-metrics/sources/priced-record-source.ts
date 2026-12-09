import { addDays, earlierDay } from '@/platform-metrics/metric-day';
import type {
  DayPricers,
  MetricValuationService,
} from '@/platform-metrics/metric-valuation.service';
import type {
  MetricPoint,
  PlatformMetricSources,
  SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import { RecordSource } from '@/platform-metrics/sources/record-source';

/**
 * A `RecordSource` whose amounts are valued in USD: it never computes past the
 * last day with stored prices, so no day is finalized with its coins unvalued.
 */
export abstract class PricedRecordSource extends RecordSource {
  constructor(
    protected readonly valuation: MetricValuationService,
    registry: PlatformMetricSources,
  ) {
    super(registry);
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const pricers = await this.valuation.pricers(from, to);
    if (pricers.through === null || pricers.through < from) {
      // No prices stored for these days yet: nothing completed, asked again later.
      return { points: [], completedThrough: addDays(from, -1) };
    }
    const until = earlierDay(to, pricers.through);
    return {
      points: await this.points(from, until, pricers),
      completedThrough: until,
    };
  }

  /** The figures of every day from `from` to `to`, both included. */
  protected abstract points(
    from: string,
    to: string,
    pricers: DayPricers,
  ): Promise<MetricPoint[]>;
}
