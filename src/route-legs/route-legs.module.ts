import { Module } from '@nestjs/common';
import { RouteLegsService } from '@/route-legs/route-legs.service';

/**
 * Chained routes charge the plan commission once: the bridges and the
 * cross-chain swaps import it to waive a later leg's commission once the leg
 * that paid is checked. No routes of its own.
 */
@Module({
  providers: [RouteLegsService],
  exports: [RouteLegsService],
})
export class RouteLegsModule {}
