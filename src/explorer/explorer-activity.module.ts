import { Module } from '@nestjs/common';
import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';

/**
 * The extension point behind the explorer's activity feed: the core's
 * `ExplorerModule` and every native plugin that keeps rows of its own import
 * this module (one instance, as every static module) and register their
 * sources, so the core never names a plugin's table.
 */
@Module({
  providers: [ExplorerActivitySources],
  exports: [ExplorerActivitySources],
})
export class ExplorerActivityModule {}
