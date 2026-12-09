import { Module } from '@nestjs/common';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';

/**
 * The extension point behind the platform metrics: the core's
 * `PlatformMetricsModule` and every native plugin that keeps rows of its own
 * import this module (one instance, as every static module) and register their
 * daily sources, so the core never names a plugin's table.
 */
@Module({
  providers: [PlatformMetricSources],
  exports: [PlatformMetricSources],
})
export class PlatformMetricSourcesModule {}
