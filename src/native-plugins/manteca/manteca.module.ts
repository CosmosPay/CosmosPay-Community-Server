import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import { LocalPaymentsWebhooksController } from '@/native-plugins/manteca/local-payments-webhooks.controller';
import { LocalPaymentsWebhooks } from '@/native-plugins/manteca/local-payments-webhooks.service';
import { LocalVerificationController } from '@/native-plugins/manteca/local-verification.controller';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import { assertMantecaConfigConsistent } from '@/native-plugins/manteca/manteca-config';
import { MantecaClient } from '@/native-plugins/manteca/manteca.client';

/**
 * The `manteca` native plugin: local payments in Latin America through the
 * regional payments partner (ramps between local money and stablecoins, local
 * QR payments, virtual accounts).
 *
 * This release serves what each of those needs first: the account holder's
 * identity verification (`/v1/local-payments/verification`), run by the
 * partner in its end-user model, and the partner's signed webhook
 * (`/v1/local-payments/webhooks`) that reports its progress.
 *
 * Served only when `PLUGINS_ENABLED` lists `manteca`. Owns
 * `local_payments_verification` and `local_payments_webhook_event`.
 */
@Module({
  controllers: [LocalVerificationController, LocalPaymentsWebhooksController],
  providers: [MantecaClient, LocalVerificationService, LocalPaymentsWebhooks],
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
