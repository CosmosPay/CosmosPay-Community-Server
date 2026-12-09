import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  RetentionHolds,
  type HeldLog,
  type RetentionHold,
} from '@/common/services/retention-holds';
import type { AppConfig } from '@/config/configuration';
import { dayStart } from '@/platform-metrics/metric-day';
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';

/** The source that counts each pruned log. */
const LOG_SOURCES: Record<HeldLog, string> = {
  request_log: METRIC_SOURCE.api,
  activity_event: METRIC_SOURCE.events,
};

/**
 * Holds the access log and activity prunes back to the last day the metrics
 * counted, so a stalled or failing run does not lose a day to the prune (by
 * `RETENTION_HOLD_MAX_DAYS` at most: the common job bounds every hold).
 *
 * It keeps that last counted day too: the log sources prove a day complete by
 * a surviving row from the day before it, so keeping only the next day would
 * leave its first rows unprovable. Registered only while the job runs.
 */
@Injectable()
export class PlatformMetricsRetentionHold
  implements RetentionHold, OnModuleInit
{
  readonly key = 'platform_metrics';

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly repository: PlatformMetricsRepository,
    private readonly holds: RetentionHolds,
  ) {}

  onModuleInit(): void {
    if (this.config.get('platformMetrics', { infer: true }).enabled) {
      this.holds.register(this);
    }
  }

  async keepFrom(log: HeldLog): Promise<Date | null> {
    const through = await this.repository.sourceThrough(LOG_SOURCES[log]);
    return through === null ? null : dayStart(through);
  }
}
