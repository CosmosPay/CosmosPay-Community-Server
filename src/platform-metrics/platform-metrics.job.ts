import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import {
  AdvisoryLockKey,
  AdvisoryLockService,
} from '@/common/services/advisory-lock.service';
import {
  ScheduledJob,
  type JobSchedule,
} from '@/common/services/scheduled-job';
import {
  addDays,
  dayOf,
  earlierDay,
  laterDay,
} from '@/platform-metrics/metric-day';
import {
  PlatformMetricSources,
  type PlatformMetricSource,
} from '@/platform-metrics/platform-metric-sources';
import { PlatformMetricsSummaryService } from '@/platform-metrics/platform-metrics-summary.service';
import {
  METRIC_SOURCE,
  PLATFORM_METRICS_LEASE_MS,
  STELLAR_FLOWS_MAX_PAGES_PER_RUN,
  STELLAR_FLOWS_SETTLE_MS,
} from '@/platform-metrics/platform-metrics.constants';
import { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';
import { StellarWalletFlowsService } from '@/platform-metrics/stellar-flows/stellar-wallet-flows.service';

/** The days a daily source computes on this run, or null when it is not due. */
export function dueWindow(
  source: Pick<PlatformMetricSource, 'refreshDays' | 'firstDay'>,
  through: string | null,
  today: string,
): { from: string; to: string } | null {
  const yesterday = addDays(today, -1);
  if (through !== null && through >= yesterday) return null;
  const first = source.firstDay(today);
  const from =
    through === null
      ? first
      : laterDay(first, addDays(through, 1 - source.refreshDays));
  return from > yesterday ? null : { from, to: yesterday };
}

/**
 * Keeps the platform metrics: every daily source once a day, as soon as the
 * day before is over (prices first, which the valued sources wait for), then
 * the Stellar wallets' scan in budgeted steps, then the closed months and
 * years frozen. Safe to run again at any time: a daily source replaces the
 * days it computes, the scan commits its figures with its cursors.
 *
 * The advisory lock only guards the claim of a lease (a row with an expiry):
 * the run itself calls the network for minutes and must not hold a database
 * transaction open, while the lease still keeps a second replica out. Logs
 * carry totals only, never an address.
 */
@Injectable()
export class PlatformMetricsJob extends ScheduledJob {
  protected readonly logger = new Logger(PlatformMetricsJob.name);
  protected readonly lockKey = AdvisoryLockKey.PlatformMetrics;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly sources: PlatformMetricSources,
    private readonly repository: PlatformMetricsRepository,
    private readonly flows: StellarWalletFlowsService,
    private readonly summaries: PlatformMetricsSummaryService,
    locks: AdvisoryLockService,
  ) {
    super(locks);
  }

  protected schedule(): JobSchedule {
    const { enabled, intervalMs } = this.config.get('platformMetrics', {
      infer: true,
    });
    return {
      enabled,
      intervalMs,
      description: enabled
        ? 'Platform metrics'
        : 'Platform metrics (PLATFORM_METRICS_ENABLED=false)',
    };
  }

  protected async cycle(): Promise<void> {
    const claimed = await this.locks.runExclusive(this.lockKey, () =>
      this.repository.claimLease(new Date(), PLATFORM_METRICS_LEASE_MS),
    );
    if (!claimed) return;
    try {
      await this.run();
    } finally {
      await this.repository.releaseLease();
    }
  }

  protected async run(): Promise<void> {
    const now = new Date();
    const today = dayOf(now);
    await this.collectDaily(today);
    await this.advanceFlows(now);
    const frozen = await this.summaries.freezeClosed(today);
    if (frozen.length > 0) {
      this.logger.log(`Platform metrics: froze ${frozen.join(', ')}`);
    }
  }

  /** Each due daily source, prices first; one failing never stops the others. */
  private async collectDaily(today: string): Promise<void> {
    const ordered = this.sources
      .list()
      .sort(
        (a, b) =>
          Number(b.key === METRIC_SOURCE.prices) -
            Number(a.key === METRIC_SOURCE.prices) ||
          a.key.localeCompare(b.key),
      );
    for (const source of ordered) {
      const disabled = source.disabledReason();
      if (disabled) {
        this.logger.debug(
          `Platform metrics: ${source.key} skipped (${disabled})`,
        );
        continue;
      }
      try {
        const through = await this.repository.sourceThrough(source.key);
        const window = dueWindow(source, through, today);
        if (!window) continue;
        const { points, completedThrough } = await source.collect(
          window.from,
          window.to,
        );
        const days = new Set(points.map((p) => p.day));
        await this.repository.upsert(source.key, points);
        if (through === null || completedThrough > through) {
          await this.repository.setSourceThrough(source.key, completedThrough);
        }
        this.logger.log(
          `Platform metrics: ${source.key} ${window.from}..${window.to}, ` +
            `${points.length} figure(s) over ${days.size} day(s), through ${completedThrough}`,
        );
      } catch (err) {
        this.logger.warn(
          `Platform metrics: ${source.key} failed, retried next run: ${(err as Error).message}`,
        );
      }
    }
  }

  /** The Stellar wallets' scan, through the last day that is over and has XLM's price. */
  private async advanceFlows(now: Date): Promise<void> {
    try {
      const prices = await this.repository.sourceThrough(METRIC_SOURCE.prices);
      if (prices === null) return;
      const settled = addDays(
        dayOf(new Date(now.getTime() - STELLAR_FLOWS_SETTLE_MS)),
        -1,
      );
      const frontier = earlierDay(settled, prices);
      const through = await this.repository.sourceThrough(this.flows.key);
      if (through !== null && through >= frontier) return;
      const run = await this.flows.advance(
        frontier,
        STELLAR_FLOWS_MAX_PAGES_PER_RUN,
      );
      this.logger.log(
        `Platform metrics: Stellar wallets ${run.scanned}/${run.wallets} scanned, ` +
          `${run.pages} page(s), ${run.complete ? `complete through ${frontier}` : 'continues next run'}`,
      );
    } catch (err) {
      this.logger.warn(
        `Platform metrics: Stellar wallets scan stopped, resumed next run: ${(err as Error).message}`,
      );
    }
  }
}
