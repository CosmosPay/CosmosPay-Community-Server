import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AdvisoryLockKey,
  AdvisoryLockService,
} from '@/common/services/advisory-lock.service';
import { JobSchedule, ScheduledJob } from '@/common/services/scheduled-job';
import type { AppConfig } from '@/config/configuration';
import { LocalWalletCheckoutsService } from '@/native-plugins/mercadopago/local-wallet-checkouts.service';
import { LocalWalletTokens } from '@/native-plugins/mercadopago/local-wallet-tokens.service';
import { isMercadoPagoConfigured } from '@/native-plugins/mercadopago/mercadopago-config';
import {
  LOCAL_WALLET_POLL_INTERVAL_MS,
  LOCAL_WALLET_REFRESH_INTERVAL_MS,
} from '@/native-plugins/mercadopago/mercadopago.constants';

/**
 * Reads the partner about open local wallet checkouts whose notification was
 * lost or never sent: the durable half of completing a session this way. On
 * the payment observer's switch (`OBSERVER_ENABLED`), like the session sweeper.
 */
@Injectable()
export class LocalWalletCheckoutPollerService extends ScheduledJob {
  protected readonly logger = new Logger(LocalWalletCheckoutPollerService.name);
  protected readonly lockKey = AdvisoryLockKey.LocalWalletCheckoutPoller;

  constructor(
    private readonly checkouts: LocalWalletCheckoutsService,
    private readonly config: ConfigService<AppConfig, true>,
    locks: AdvisoryLockService,
  ) {
    super(locks);
  }

  protected schedule(): JobSchedule {
    return {
      enabled:
        this.config.get('observer', { infer: true }).enabled &&
        isMercadoPagoConfigured(
          this.config.get('mercadoPago', { infer: true }),
        ),
      intervalMs: LOCAL_WALLET_POLL_INTERVAL_MS,
      description: 'Local wallet checkout poller',
    };
  }

  protected run(): Promise<void> {
    return this.checkouts.poll();
  }
}

/** Refreshes the merchants' tokens before they expire (they last 180 days). */
@Injectable()
export class LocalWalletTokenRefresherService extends ScheduledJob {
  protected readonly logger = new Logger(LocalWalletTokenRefresherService.name);
  protected readonly lockKey = AdvisoryLockKey.LocalWalletTokenRefresher;

  constructor(
    private readonly tokens: LocalWalletTokens,
    private readonly config: ConfigService<AppConfig, true>,
    locks: AdvisoryLockService,
  ) {
    super(locks);
  }

  protected schedule(): JobSchedule {
    return {
      enabled:
        this.config.get('observer', { infer: true }).enabled &&
        isMercadoPagoConfigured(
          this.config.get('mercadoPago', { infer: true }),
        ),
      intervalMs: LOCAL_WALLET_REFRESH_INTERVAL_MS,
      description: 'Local wallet token refresher',
    };
  }

  protected run(): Promise<void> {
    return this.tokens.refreshDue();
  }
}
