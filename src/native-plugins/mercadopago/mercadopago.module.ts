import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CheckoutMethodsModule } from '@/checkout-sessions/checkout-methods.module';
import type { AppConfig } from '@/config/configuration';
import { LocalWalletCheckoutsService } from '@/native-plugins/mercadopago/local-wallet-checkouts.service';
import { LocalWalletConnectionsService } from '@/native-plugins/mercadopago/local-wallet-connections.service';
import {
  LocalWalletCheckoutPollerService,
  LocalWalletTokenRefresherService,
} from '@/native-plugins/mercadopago/local-wallet-jobs.service';
import { LocalWalletPagesController } from '@/native-plugins/mercadopago/local-wallet-pages.controller';
import { LocalWalletTokens } from '@/native-plugins/mercadopago/local-wallet-tokens.service';
import { LocalWalletController } from '@/native-plugins/mercadopago/local-wallet.controller';
import { assertMercadoPagoConfig } from '@/native-plugins/mercadopago/mercadopago-config';
import { MercadoPagoClient } from '@/native-plugins/mercadopago/mercadopago.client';

/**
 * The `mercadopago` native plugin: the `local_wallet` method of checkout
 * sessions. A merchant connects their own account at the local wallet
 * partner by OAuth (`/v1/checkout/local-wallet`); a session priced in that
 * account's currency then also offers the partner's checkout, paid into the
 * merchant's account with the platform's commission as the partner's
 * marketplace fee; the partner's notifications
 * (`/v1/payment-links/checkout-sessions/{id}/local-wallet/notifications`) and
 * a poller read the payment and complete the session.
 *
 * Served only when `PLUGINS_ENABLED` lists `mercadopago`. Registers into the
 * core's `CheckoutMethods`; owns `mercadopago_connection`,
 * `mercadopago_oauth_state` and `mercadopago_checkout`.
 */
@Module({
  imports: [CheckoutMethodsModule],
  controllers: [LocalWalletController, LocalWalletPagesController],
  providers: [
    MercadoPagoClient,
    LocalWalletTokens,
    LocalWalletCheckoutsService,
    LocalWalletConnectionsService,
    LocalWalletCheckoutPollerService,
    LocalWalletTokenRefresherService,
  ],
})
export class MercadoPagoModule {
  constructor(config: ConfigService<AppConfig, true>) {
    const notes = assertMercadoPagoConfig(
      config.get('mercadoPago', { infer: true }),
      [
        config.get('apisix', { infer: true }).gatewaySecret,
        config.get('mercadoPago', { infer: true }).clientSecret,
      ].filter(Boolean),
    );
    const logger = new Logger(MercadoPagoModule.name);
    for (const note of notes) logger.warn(note);
  }
}
