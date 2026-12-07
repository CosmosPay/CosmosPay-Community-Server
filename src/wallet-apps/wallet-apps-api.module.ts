import { Module } from '@nestjs/common';
import { AdminModule } from '@/admin/admin.module';
import { WalletAppsAdminController } from '@/wallet-apps/admin/wallet-apps-admin.controller';
import { WalletAppsAdminService } from '@/wallet-apps/admin/wallet-apps-admin.service';
import { WalletAppsController } from '@/wallet-apps/wallet-apps.controller';
import { WalletAppsModule } from '@/wallet-apps/wallet-apps.module';

/**
 * `/v1/wallet-apps`: the registry routes and each app's key set; and the shared
 * app review under `/v1/admin/wallet-apps`, behind the core's admin guard
 * (imported from `AdminModule`, as native plugins do).
 */
@Module({
  imports: [WalletAppsModule, AdminModule],
  controllers: [WalletAppsController, WalletAppsAdminController],
  providers: [WalletAppsAdminService],
})
export class WalletAppsApiModule {}
