import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import { LocalAccountsController } from '@/native-plugins/manteca/local-accounts.controller';
import { LocalAccountsService } from '@/native-plugins/manteca/local-accounts.service';
import { LocalPaymentsWebhooksController } from '@/native-plugins/manteca/local-payments-webhooks.controller';
import { LocalPaymentsWebhooks } from '@/native-plugins/manteca/local-payments-webhooks.service';
import { LocalQrPaymentsController } from '@/native-plugins/manteca/local-qr-payments.controller';
import { LocalQrPaymentsService } from '@/native-plugins/manteca/local-qr-payments.service';
import { LocalRampsController } from '@/native-plugins/manteca/local-ramps.controller';
import { LocalRampsService } from '@/native-plugins/manteca/local-ramps.service';
import { LocalVerificationController } from '@/native-plugins/manteca/local-verification.controller';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import { assertMantecaConfigConsistent } from '@/native-plugins/manteca/manteca-config';
import { MantecaClient } from '@/native-plugins/manteca/manteca.client';

/**
 * The `manteca` native plugin: local payments in Latin America through the
 * regional payments partner (ramps between local money and stablecoins, local
 * QR payments, virtual accounts).
 *
 * It serves the account holder's identity verification
 * (`/v1/local-payments/verification`), run by the partner in its end-user
 * model; purchases and sales of stablecoins for local money
 * (`/v1/local-payments/ramps`); merchants' local QR codes and payment keys
 * paid from the person's stablecoin (`/v1/local-payments/qr-payments`); bank
 * accounts of the person's own in local money (`/v1/local-payments/accounts`);
 * and the partner's signed webhook
 * (`/v1/local-payments/webhooks`) that reports their progress.
 *
 * Served only when `PLUGINS_ENABLED` lists `manteca`. Owns
 * `local_payments_verification`, `local_payments_ramp`,
 * `local_payments_qr_payment`, `local_payments_account`,
 * `local_payments_account_transfer` and `local_payments_webhook_event`.
 */
@Module({
  controllers: [
    LocalVerificationController,
    LocalRampsController,
    LocalQrPaymentsController,
    LocalAccountsController,
    LocalPaymentsWebhooksController,
  ],
  providers: [
    MantecaClient,
    LocalVerificationService,
    LocalRampsService,
    LocalQrPaymentsService,
    LocalAccountsService,
    LocalPaymentsWebhooks,
  ],
})
export class MantecaModule {
  constructor(config: ConfigService<AppConfig, true>) {
    const notes = assertMantecaConfigConsistent(
      config.get('manteca', { infer: true }),
    );
    const logger = new Logger(MantecaModule.name);
    for (const note of notes) logger.warn(note);
  }
}
