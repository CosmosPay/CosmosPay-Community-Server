import { Module } from '@nestjs/common';
import { WalletAppSourcesService } from '@/wallet-apps/wallet-app-sources.service';
import { WalletAppsService } from '@/wallet-apps/wallet-apps.service';

/**
 * The wallet app registry's service, with no routes: the wallet sign-in imports
 * it to resolve the app a request came from. The routes live in
 * `WalletAppsApiModule`, registered last in `AppModule` so the published spec's
 * existing paths keep their order.
 */
@Module({
  providers: [WalletAppsService, WalletAppSourcesService],
  exports: [WalletAppsService],
})
export class WalletAppsModule {}
