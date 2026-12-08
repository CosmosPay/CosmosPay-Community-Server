import { Module } from '@nestjs/common';
import { CctpController } from '@/cctp/cctp.controller';
import { CctpService } from '@/cctp/cctp.service';
import { IrisClient } from '@/cctp/iris.client';
import { RouteLegsModule } from '@/route-legs/route-legs.module';
import { SolanaModule } from '@/solana/solana.module';

/**
 * USDC out of Stellar through the USDC bridge. Stateless: no table, so no
 * migration; the ledger and the bridge's attestation API are the record.
 */
@Module({
  imports: [SolanaModule, RouteLegsModule],
  controllers: [CctpController],
  providers: [CctpService, IrisClient],
})
export class CctpModule {}
