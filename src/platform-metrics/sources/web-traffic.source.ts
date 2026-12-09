import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import { parseWebZone } from '@/config/platform-metrics-env';
import {
  addDays,
  dayOf,
  daysBetween,
  earlierDay,
  laterDay,
} from '@/platform-metrics/metric-day';
import {
  PlatformMetricSources,
  type MetricPoint,
  type PlatformMetricSource,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  METRIC_SOURCE,
  PLATFORM_METRICS_START_DAY,
  REFRESH_DAYS,
  WEB_TRAFFIC_DEFAULT_LOOKBACK_DAYS,
  WEB_TRAFFIC_QUERY_DAYS,
} from '@/platform-metrics/platform-metrics.constants';
import {
  WebTrafficClient,
  type ZoneDay,
} from '@/platform-metrics/sources/web-traffic.client';

/**
 * Daily web traffic of the configured zones (`requests`, `page_views`,
 * `unique_visitors`, `bytes`, `threats`, and `visits` when the plan exposes
 * them; one row per zone name). The upstream keeps a short history (about 30
 * days on the free plan), so a first run backfills what it still has, and a day
 * past that window is never asked for again: it would come back empty and
 * overwrite the figure kept here.
 */
@Injectable()
export class WebTrafficMetricSource
  implements PlatformMetricSource, OnModuleInit
{
  private readonly logger = new Logger(WebTrafficMetricSource.name);
  readonly key = METRIC_SOURCE.web;
  readonly refreshDays = REFRESH_DAYS.web;
  /** Zone ids looked up by name, kept for the life of the process. */
  private readonly zoneIds = new Map<string, string>();

  constructor(
    private readonly client: WebTrafficClient,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly registry: PlatformMetricSources,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  disabledReason(): string | null {
    const { apiToken, zones } = this.config.get('platformMetrics', {
      infer: true,
    }).web;
    if (!apiToken) return 'PLATFORM_METRICS_CLOUDFLARE_API_TOKEN is not set';
    if (zones.length === 0) return 'PLATFORM_METRICS_CLOUDFLARE_ZONES is empty';
    return null;
  }

  firstDay(): string {
    // The upstream's own limit is applied per zone in `collect`, where it can be read.
    return PLATFORM_METRICS_START_DAY;
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const points: MetricPoint[] = [];
    const today = dayOf(new Date());
    for (const entry of this.config.get('platformMetrics', { infer: true }).web
      .zones) {
      const zone = parseWebZone(entry);
      if (!zone) continue; // refused at boot; never reached
      const id = zone.id ?? (await this.lookup(zone.name));
      if (!id) {
        this.logger.warn(
          `Web traffic: the token sees no zone named ${zone.name}; skipped`,
        );
        continue;
      }
      const retention = await this.client.dailyRetentionSeconds(id);
      const start = laterDay(from, oldestFullDay(today, retention));
      if (start > to) continue;
      const days: ZoneDay[] = [];
      for (let s = start; s <= to; s = addDays(s, WEB_TRAFFIC_QUERY_DAYS)) {
        const e = earlierDay(addDays(s, WEB_TRAFFIC_QUERY_DAYS - 1), to);
        days.push(...(await this.client.daily(id, s, e)));
      }
      points.push(...zoneDayPoints(zone.name, days, start, to));
      points.push(...(await this.visits(zone.name, id, start, to)));
    }
    return { points, completedThrough: to };
  }

  private async lookup(name: string): Promise<string | null> {
    const known = this.zoneIds.get(name);
    if (known) return known;
    const id = await this.client.zoneId(name);
    if (id) this.zoneIds.set(name, id);
    return id;
  }

  /**
   * Visits per day, newest first, until the first day the plan does not expose
   * them (its adaptive dataset keeps less history than the daily one).
   */
  private async visits(
    name: string,
    id: string,
    from: string,
    to: string,
  ): Promise<MetricPoint[]> {
    const points: MetricPoint[] = [];
    for (const day of daysBetween(from, to).reverse()) {
      try {
        const visits = await this.client.visits(id, day);
        points.push({ day, metric: 'visits', dimension: name, value: visits });
      } catch (err) {
        this.logger.log(
          `Web traffic: visits not available for ${name} from ${day} back (${(err as Error).message})`,
        );
        break;
      }
    }
    return points;
  }
}

/**
 * The oldest day the upstream still holds in full: the day after the one its
 * retention cuts into (`retentionSeconds`, or the free plan's window when it
 * does not say).
 */
export function oldestFullDay(
  today: string,
  retentionSeconds: number | null,
): string {
  const days =
    retentionSeconds === null
      ? WEB_TRAFFIC_DEFAULT_LOOKBACK_DAYS
      : Math.floor(retentionSeconds / 86_400);
  return addDays(today, 1 - days);
}

/** The figures of a zone's days, within `from`..`to`. */
export function zoneDayPoints(
  zone: string,
  days: readonly ZoneDay[],
  from: string,
  to: string,
): MetricPoint[] {
  return days
    .filter((d) => d.day >= from && d.day <= to)
    .flatMap((d) => [
      { day: d.day, metric: 'requests', dimension: zone, value: d.requests },
      { day: d.day, metric: 'page_views', dimension: zone, value: d.pageViews },
      {
        day: d.day,
        metric: 'unique_visitors',
        dimension: zone,
        value: d.uniqueVisitors,
      },
      { day: d.day, metric: 'bytes', dimension: zone, value: d.bytes },
      { day: d.day, metric: 'threats', dimension: zone, value: d.threats },
    ]);
}
