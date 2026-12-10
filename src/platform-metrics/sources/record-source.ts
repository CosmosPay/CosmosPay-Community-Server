import type { OnModuleInit } from '@nestjs/common';
import type {
  PlatformMetricSource,
  PlatformMetricSources,
  SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  PLATFORM_METRICS_START_DAY,
  REFRESH_DAYS,
} from '@/platform-metrics/platform-metrics.constants';

/**
 * A source over this database's own records: always runnable, it backfills
 * from the platform's start day (the rows are all still here) and computes the
 * last week again on every run, since a record's status moves after the day it
 * was made. It registers itself when its module initializes.
 */
export abstract class RecordSource
  implements PlatformMetricSource, OnModuleInit
{
  abstract readonly key: string;
  readonly refreshDays: number = REFRESH_DAYS.records;

  constructor(private readonly registry: PlatformMetricSources) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  disabledReason(): string | null {
    return null;
  }

  firstDay(_today: string): string {
    return PLATFORM_METRICS_START_DAY;
  }

  abstract collect(from: string, to: string): Promise<SourceCollection>;
}
