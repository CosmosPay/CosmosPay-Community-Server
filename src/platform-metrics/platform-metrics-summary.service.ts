import { Injectable } from '@nestjs/common';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import {
  addDays,
  closedPeriods,
  dayCount,
  isDay,
  parsePeriod,
  previousPeriod,
  type MetricPeriod,
} from '@/platform-metrics/metric-day';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import {
  buildSummary,
  type PlatformMetricsSummary,
  type SourceCoverage,
} from '@/platform-metrics/platform-metrics-summary';
import {
  FREEZE_GRACE_DAYS,
  METRIC_SOURCE,
  METRICS_SERIES_MAX_DAYS,
  PLATFORM_METRICS_START_DAY,
} from '@/platform-metrics/platform-metrics.constants';
import {
  PlatformMetricsRepository,
  type SeriesRow,
} from '@/platform-metrics/platform-metrics.repository';

/**
 * The admin summaries: a month or a year beside the one before it, served from
 * its frozen snapshot once the period is closed and frozen, computed from the
 * daily rows otherwise; and a source's raw daily series. Reads only.
 */
@Injectable()
export class PlatformMetricsSummaryService {
  constructor(
    private readonly repository: PlatformMetricsRepository,
    private readonly sources: PlatformMetricSources,
  ) {}

  async summary(
    periodText: string,
    live = false,
  ): Promise<PlatformMetricsSummary> {
    const period = parsePeriod(periodText);
    if (!period) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'period must be YYYY-MM or YYYY',
      );
    }
    if (!live) {
      const frozen = await this.repository.snapshot(period.period);
      if (frozen) return frozen.summary as PlatformMetricsSummary;
    }
    return this.compute(period);
  }

  async series(
    source: string,
    metric: string | undefined,
    from: string,
    to: string,
  ): Promise<{ source: string; metric: string | null; rows: SeriesRow[] }> {
    if (!isDay(from) || !isDay(to) || to < from) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'from and to must be real days, from on or before to',
      );
    }
    if (dayCount(from, to) > METRICS_SERIES_MAX_DAYS) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `A series spans at most ${METRICS_SERIES_MAX_DAYS} days`,
      );
    }
    return {
      source,
      metric: metric ?? null,
      rows: await this.repository.series(source, metric, from, to),
    };
  }

  /**
   * Freezes every month and year that closed before `today` and is not frozen
   * yet, once each enabled source has completed it, or `FREEZE_GRACE_DAYS`
   * after it closed whatever is still behind. Returns the periods frozen.
   */
  async freezeClosed(today: string): Promise<string[]> {
    const frozen = await this.repository.snapshotPeriods();
    const throughs = await this.throughs();
    const frozenNow: string[] = [];
    for (const period of closedPeriods(PLATFORM_METRICS_START_DAY, today)) {
      if (frozen.has(period.period)) continue;
      const caughtUp = Object.values(throughs).every(
        (c) => c.status === 'disabled' || (c.through ?? '') >= period.to,
      );
      const graceOver = today > addDays(period.to, FREEZE_GRACE_DAYS);
      if (!caughtUp && !graceOver) continue;
      const summary = await this.compute(period);
      await this.repository.saveSnapshot(period.period, {
        ...summary,
        frozen: true,
        frozenAt: new Date().toISOString(),
      });
      frozenNow.push(period.period);
    }
    return frozenNow;
  }

  private async compute(period: MetricPeriod): Promise<PlatformMetricsSummary> {
    const previous = previousPeriod(period);
    const [rows, previousRows, throughs] = await Promise.all([
      this.repository.periodRows(period.from, period.to),
      this.repository.periodRows(previous.from, previous.to),
      this.throughs(),
    ]);
    const coverage: Record<string, SourceCoverage> = {};
    for (const [source, c] of Object.entries(throughs)) {
      coverage[source] =
        c.status === 'disabled'
          ? c
          : {
              through: c.through,
              status: (c.through ?? '') >= period.to ? 'complete' : 'partial',
            };
    }
    return buildSummary({ period, previous, rows, previousRows, coverage });
  }

  /** Every source's last completed day, and whether this deployment runs it. */
  private async throughs(): Promise<Record<string, SourceCoverage>> {
    const stored = await this.repository.allSourcesThrough();
    const out: Record<string, SourceCoverage> = {};
    const keys = [
      ...this.sources.list().map((s) => ({
        key: s.key,
        disabled: s.disabledReason() !== null,
      })),
      { key: METRIC_SOURCE.stellarWallets, disabled: false },
    ];
    for (const { key, disabled } of keys.sort((a, b) =>
      a.key.localeCompare(b.key),
    )) {
      out[key] = {
        through: stored[key] ?? null,
        status: disabled ? 'disabled' : 'partial',
      };
    }
    return out;
  }
}
