import { Module } from '@nestjs/common';
import { CheckoutMethods } from '@/checkout-sessions/checkout-methods';

/**
 * The extension point between checkout sessions and the plugins that serve
 * their other ways to pay. Imported by checkout sessions and by each such
 * plugin: one instance, as every static module.
 */
@Module({
  providers: [CheckoutMethods],
  exports: [CheckoutMethods],
})
export class CheckoutMethodsModule {}
