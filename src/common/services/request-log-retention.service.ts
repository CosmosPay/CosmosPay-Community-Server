import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/prisma/prisma.service';
import {
  EXCLUDE_REDACTED,
  REDACTED_PAYLOAD,
} from '@/webhooks/webhook-payload-retention';
import {
  AdvisoryLockKey,
  AdvisoryLockService,
} from '@/common/services/advisory-lock.service';
import { RetentionHolds } from '@/common/services/retention-holds';
import { JobSchedule, ScheduledJob } from '@/common/services/scheduled-job';

/**
 * Background retention for the two tables that accumulate personal data as a
 * side effect of normal operation.
 *
 * `request_log` is append-only (written by LoggingInterceptor) and holds payer
 * IP / user-agent; without retention it grows forever and the dashboard "API
 * logs" query degrades with volume. Those rows are deleted outright.
 *
 * `webhook_delivery.payload` is the event body as sent, and for
 * `RECEIVER_UPDATED` that body is the provider's complete KYC dossier — tax id,
 * address, identity-document links. The delivery row is the audit trail and is
 * kept; only the body is cleared, and only once the delivery is terminal and
 * past any redelivery window, so nothing that could still be retried loses what
 * it needs to re-send.
 *
 * `activity_event` is the same argument as `request_log`, one layer out: it is
 * what the WALLET and the DASHBOARD reported about themselves, IP and user agent
 * included, and it is the fastest-growing table in the service because a client
 * reports things that never become a request at all. Those rows are deleted
 * outright too. It shares this job rather than starting a fourth timer — the
 * three prunes are one policy ("do not keep personal data forever") on three
 * tables.
 *
 * Each cycle drains in short `batchSize` calls (short locks) and loops until the
 * backlog is empty or `maxPerCycle` is hit, so a large history can catch up
 * without waiting one batch per hour.
 *
 * A module that counts a day of the access log or the activity feed after it
 * is over (the platform metrics) can hold those two prunes back until it has
 * ({@link RetentionHolds}), by a bounded number of days at most.
 *
 * The timer, the no-overlap latch, `unref`, the advisory lock and the
 * swallow-at-the-boundary all come from {@link ScheduledJob}.
 */
@Injectable()
export class RequestLogRetentionService extends ScheduledJob {
  protected readonly logger = new Logger(RequestLogRetentionService.name);
  protected readonly lockKey = AdvisoryLockKey.RequestLogRetention;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    locks: AdvisoryLockService,
    private readonly holds: RetentionHolds,
  ) {
    super(locks);
  }

  protected schedule(): JobSchedule {
    const {
      retentionDays,
      pruneIntervalMs,
      deliveryPayloadDays,
      activityEventDays,
    } = this.config.get('requestLogRetention', { infer: true });
    const anyEnabled =
      retentionDays > 0 || deliveryPayloadDays > 0 || activityEventDays > 0;
    return {
      // One timer serves three prunes, so it runs while *any* of them is enabled.
      enabled: anyEnabled,
      intervalMs: pruneIntervalMs,
      description: anyEnabled
        ? `Retention (request logs ${retentionDays}d, delivery bodies ${deliveryPayloadDays}d, activity ${activityEventDays}d)`
        : 'Retention (REQUEST_LOG_RETENTION_DAYS=0, WEBHOOK_PAYLOAD_RETENTION_DAYS=0, ACTIVITY_RETENTION_DAYS=0)',
    };
  }

  protected async run(): Promise<void> {
    await this.prune();
    await this.pruneActivityEvents();
    await this.pruneDeliveryPayloads();
  }

  private async prune(): Promise<void> {
    const { retentionDays, batchSize, maxPerCycle } = this.config.get(
      'requestLogRetention',
      { infer: true },
    );
    if (retentionDays <= 0) return;

    const cutoff = await this.holds.cutoff(
      'request_log',
      retentionDays,
      new Date(),
    );
    const take = Math.max(1, batchSize);
    const cap = Math.max(take, maxPerCycle);
    let deleted = 0;
    // Bound the loop by rows *examined*, not rows deleted. `deleted` only
    // advances when this cycle wins the delete, so a replica racing a sibling
    // (or a concurrent manual cleanup) could see count 0 on every batch while
    // still finding a full page of candidates — leaving `deleted < cap` true
    // forever and turning a bounded prune into an unbounded scan of the table.
    let examined = 0;

    while (deleted < cap && examined < cap) {
      const takeNow = Math.min(take, cap - examined);
      // deleteMany has no take — select a bounded id set first, then delete.
      const stale = await this.prisma.requestLog.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: takeNow,
      });
      if (stale.length === 0) break;
      examined += stale.length;

      const result = await this.prisma.requestLog.deleteMany({
        where: { id: { in: stale.map((r) => r.id) } },
      });
      deleted += result.count;

      // Short batch ⇒ nothing (or almost nothing) left past the cutoff.
      if (stale.length < takeNow) break;
    }

    if (deleted > 0) {
      this.logger.log(
        `Request log prune deleted ${deleted} row(s) older than ${cutoff.toISOString()}`,
      );
    }
  }

  /**
   * Deletes client activity past its window, in the same bounded batches.
   *
   * Kept separate from {@link prune} rather than generalized over a table name:
   * the two read different config keys and Prisma's delegates are not
   * interchangeable values, so "one parameterized prune" would be a switch on a
   * string that returns `any`. Two short loops that say what they delete are
   * worth more than one that does not.
   */
  private async pruneActivityEvents(): Promise<void> {
    const { activityEventDays, batchSize, maxPerCycle } = this.config.get(
      'requestLogRetention',
      { infer: true },
    );
    if (activityEventDays <= 0) return;

    const cutoff = await this.holds.cutoff(
      'activity_event',
      activityEventDays,
      new Date(),
    );
    const take = Math.max(1, batchSize);
    const cap = Math.max(take, maxPerCycle);
    let deleted = 0;
    // Bounded by rows EXAMINED, for the reason spelled out in `prune`: a
    // replica racing a sibling sees count 0 on a batch it still found rows for,
    // and bounding on `deleted` would turn that into an unbounded scan.
    let examined = 0;

    while (deleted < cap && examined < cap) {
      const takeNow = Math.min(take, cap - examined);
      const stale = await this.prisma.activityEvent.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: takeNow,
      });
      if (stale.length === 0) break;
      examined += stale.length;

      const result = await this.prisma.activityEvent.deleteMany({
        where: { id: { in: stale.map((r) => r.id) } },
      });
      deleted += result.count;

      if (stale.length < takeNow) break;
    }

    if (deleted > 0) {
      this.logger.log(
        `Activity prune deleted ${deleted} row(s) older than ${cutoff.toISOString()}`,
      );
    }
  }

  /**
   * Clears the stored body of settled deliveries past the retention window.
   *
   * Only terminal deliveries are touched. A PENDING or RETRYING row still needs
   * its body to re-send byte for byte — the signature covers the body — so
   * clearing it would turn a recoverable delivery into a permanently broken
   * one. `payload` is non-nullable, so it is replaced with a tombstone marking
   * what was cleared and when, rather than deleted.
   */
  private async pruneDeliveryPayloads(): Promise<void> {
    const { deliveryPayloadDays, batchSize, maxPerCycle } = this.config.get(
      'requestLogRetention',
      { infer: true },
    );
    if (deliveryPayloadDays <= 0) return;

    const cutoff = new Date(
      Date.now() - deliveryPayloadDays * 24 * 60 * 60 * 1000,
    );
    const take = Math.max(1, batchSize);
    const cap = Math.max(take, maxPerCycle);
    let cleared = 0;
    let examined = 0;

    while (examined < cap) {
      const stale = await this.prisma.webhookDelivery.findMany({
        where: {
          createdAt: { lt: cutoff },
          status: { in: ['SUCCEEDED', 'FAILED'] },
          // Excludes rows already cleared, so a cleared row is never picked
          // up twice and the loop terminates.
          ...EXCLUDE_REDACTED,
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: Math.min(take, cap - examined),
      });
      if (stale.length === 0) break;
      examined += stale.length;

      const result = await this.prisma.webhookDelivery.updateMany({
        where: { id: { in: stale.map((r) => r.id) } },
        data: { payload: REDACTED_PAYLOAD },
      });
      cleared += result.count;
    }

    if (cleared > 0) {
      this.logger.log(
        `Cleared the body of ${cleared} webhook delivery row(s) older than ${cutoff.toISOString()}`,
      );
    }
  }
}
