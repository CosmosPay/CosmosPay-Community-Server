import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CheckoutSessionsService } from '@/checkout-sessions/checkout-sessions.service';
import {
  AdvisoryLockKey,
  AdvisoryLockService,
} from '@/common/services/advisory-lock.service';
import { JobSchedule, ScheduledJob } from '@/common/services/scheduled-job';
import type { AppConfig } from '@/config/configuration';

/**
 * The durable half of checkout sessions: completes a session whose payment
 * intent settled when the bus event was lost, expires open sessions past
 * `expiresAt` (`CHECKOUT_SESSION_EXPIRED`), and hands again every terminal
 * webhook a crash interrupted.
 *
 * It runs on the payment intent observer's schedule (`OBSERVER_ENABLED`,
 * `OBSERVER_INTERVAL_MS`), as the receipt sweeper does: the same payments,
 * one switch.
 */
@Injectable()
export class CheckoutSessionSweeperService extends ScheduledJob {
  protected readonly logger = new Logger(CheckoutSessionSweeperService.name);
  protected readonly lockKey = AdvisoryLockKey.CheckoutSessionSweeper;

  constructor(
    private readonly sessions: CheckoutSessionsService,
    private readonly config: ConfigService<AppConfig, true>,
    locks: AdvisoryLockService,
  ) {
    super(locks);
  }

  protected schedule(): JobSchedule {
    const { enabled, intervalMs } = this.config.get('observer', {
      infer: true,
    });
    return {
      enabled,
      intervalMs,
      description: 'Checkout session sweeper',
    };
  }

  protected run(): Promise<void> {
    return this.sessions.sweep();
  }
}
