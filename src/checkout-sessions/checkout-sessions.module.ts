import { Module } from '@nestjs/common';
import { CheckoutMethodsModule } from '@/checkout-sessions/checkout-methods.module';
import { CheckoutPagesController } from '@/checkout-sessions/checkout-pages.controller';
import { CheckoutSessionSweeperService } from '@/checkout-sessions/checkout-session-sweeper.service';
import { CheckoutSessionsController } from '@/checkout-sessions/checkout-sessions.controller';
import { CheckoutSessionsService } from '@/checkout-sessions/checkout-sessions.service';
import { PaymentIntentsModule } from '@/payment-intents/payment-intents.module';
import { WebhooksModule } from '@/webhooks/webhooks.module';

/**
 * Checkout sessions (`/v1/checkout/sessions`, and `/v1/payment-links/checkout-sessions/{id}`
 * for the hosted page): one purchase offered in every way the merchant can
 * be paid, reported with one webhook. Owns `checkout_session`; reaches
 * payment intents only through `PaymentIntentsService`, and reads their
 * status to complete a session. Its other ways to pay are native plugins',
 * met at `CheckoutMethodsModule`, where this service registers as the ledger
 * they complete a session through.
 */
@Module({
  imports: [PaymentIntentsModule, WebhooksModule, CheckoutMethodsModule],
  controllers: [CheckoutSessionsController, CheckoutPagesController],
  providers: [CheckoutSessionsService, CheckoutSessionSweeperService],
})
export class CheckoutSessionsModule {}
