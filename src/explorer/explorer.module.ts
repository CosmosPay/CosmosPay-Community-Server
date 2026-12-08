import { Module } from '@nestjs/common';
import { OidcModule } from '@/common/oidc/oidc.module';
import { ExplorerAccountService } from '@/explorer/explorer-account.service';
import { ExplorerActivityModule } from '@/explorer/explorer-activity.module';
import { ExplorerCoreActivity } from '@/explorer/explorer-core-activity';
import { ExplorerTokenService } from '@/explorer/explorer-token.service';
import { ExplorerController } from '@/explorer/explorer.controller';

/**
 * The Cosmos Explorer's read of a signed-in person's Cosmos Wallet account
 * (`GET /v1/explorer/account`). Verifies the explorer's own access tokens
 * against its OpenID provider (the shared `OidcModule` cache), reads the
 * account's wallets, and merges the activity every registered source reports
 * for the account's own consumer: the core's tables here, a native plugin's
 * through `ExplorerActivityModule`.
 */
@Module({
  imports: [OidcModule, ExplorerActivityModule],
  controllers: [ExplorerController],
  providers: [
    ExplorerTokenService,
    ExplorerAccountService,
    ExplorerCoreActivity,
  ],
})
export class ExplorerModule {}
