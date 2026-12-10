import { Injectable, type OnModuleInit } from '@nestjs/common';
import { addDays, earlierDay } from '@/platform-metrics/metric-day';
import {
  PlatformMetricSources,
  type MetricPoint,
  type PlatformMetricSource,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  METRIC_SOURCE,
  PACKAGE_DOWNLOADS_MAX_RANGE_DAYS,
  PACKAGE_DOWNLOADS_PACKAGES,
  PLATFORM_METRICS_START_DAY,
  REFRESH_DAYS,
} from '@/platform-metrics/platform-metrics.constants';
import { PackageDownloadsClient } from '@/platform-metrics/sources/package-downloads.client';

/**
 * Daily downloads of the published SDK packages (`downloads`, one row per
 * package), backfilled from the platform's start: the registry keeps the
 * history. A package the registry does not know yet adds nothing.
 */
@Injectable()
export class PackageDownloadsMetricSource
  implements PlatformMetricSource, OnModuleInit
{
  readonly key = METRIC_SOURCE.packages;
  readonly refreshDays = REFRESH_DAYS.packages;

  constructor(
    private readonly client: PackageDownloadsClient,
    private readonly registry: PlatformMetricSources,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  disabledReason(): string | null {
    return null;
  }

  firstDay(): string {
    return PLATFORM_METRICS_START_DAY;
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const points: MetricPoint[] = [];
    for (const pkg of PACKAGE_DOWNLOADS_PACKAGES) {
      for (const [start, end] of rangesOf(from, to)) {
        const days = await this.client.range(pkg, start, end);
        for (const row of days ?? []) {
          if (row.day < from || row.day > to) continue;
          points.push({
            day: row.day,
            metric: 'downloads',
            dimension: pkg,
            value: row.downloads,
          });
        }
      }
    }
    return { points, completedThrough: to };
  }
}

/** `from`..`to` cut into spans the registry answers in one call. */
export function rangesOf(from: string, to: string): [string, string][] {
  const out: [string, string][] = [];
  for (let start = from; start <= to;) {
    const end = earlierDay(
      addDays(start, PACKAGE_DOWNLOADS_MAX_RANGE_DAYS - 1),
      to,
    );
    out.push([start, end]);
    start = addDays(end, 1);
  }
  return out;
}
