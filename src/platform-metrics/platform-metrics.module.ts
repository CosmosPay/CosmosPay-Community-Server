import { Module } from '@nestjs/common';
import { AdminModule } from '@/admin/admin.module';
import { NearIntentsModule } from '@/near-intents/near-intents.module';
import { MetricValuationService } from '@/platform-metrics/metric-valuation.service';
import { PlatformMetricSourcesModule } from '@/platform-metrics/platform-metric-sources.module';
import { PlatformMetricsController } from '@/platform-metrics/platform-metrics.controller';
import { PlatformMetricsJob } from '@/platform-metrics/platform-metrics.job';
import { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';
import { PlatformMetricsRetentionHold } from '@/platform-metrics/platform-metrics-retention-hold';
import { PlatformMetricsSummaryService } from '@/platform-metrics/platform-metrics-summary.service';
import { ApiRequestsMetricSource } from '@/platform-metrics/sources/api-requests.source';
import { CheckoutMetricSource } from '@/platform-metrics/sources/checkout.source';
import { EventsMetricSource } from '@/platform-metrics/sources/events.source';
import { LiquidityMetricSource } from '@/platform-metrics/sources/liquidity.source';
import { PackageDownloadsClient } from '@/platform-metrics/sources/package-downloads.client';
import { PackageDownloadsMetricSource } from '@/platform-metrics/sources/package-downloads.source';
import { PaymentsMetricSource } from '@/platform-metrics/sources/payments.source';
import { PricesMetricSource } from '@/platform-metrics/sources/prices.source';
import { SwapsMetricSource } from '@/platform-metrics/sources/swaps.source';
import { WalletsMetricSource } from '@/platform-metrics/sources/wallets.source';
import { WebTrafficClient } from '@/platform-metrics/sources/web-traffic.client';
import { WebTrafficMetricSource } from '@/platform-metrics/sources/web-traffic.source';
import { StellarWalletFlowsService } from '@/platform-metrics/stellar-flows/stellar-wallet-flows.service';

/**
 * The platform's own daily figures (product owner, 2026-12-08: a yearly
 * "wrapped" and monthly and annual summaries, kept by the server because the
 * web analytics keep 30 days and the request and event logs are pruned): the
 * core's sources, the Stellar wallets' scan, the job that keeps them and the
 * console's summary routes. Native plugins add their own sources through
 * `PlatformMetricSourcesModule`.
 */
@Module({
  imports: [AdminModule, NearIntentsModule, PlatformMetricSourcesModule],
  controllers: [PlatformMetricsController],
  providers: [
    PlatformMetricsRepository,
    MetricValuationService,
    PlatformMetricsSummaryService,
    PlatformMetricsJob,
    PlatformMetricsRetentionHold,
    StellarWalletFlowsService,
    PackageDownloadsClient,
    WebTrafficClient,
    PricesMetricSource,
    PackageDownloadsMetricSource,
    WebTrafficMetricSource,
    PaymentsMetricSource,
    SwapsMetricSource,
    LiquidityMetricSource,
    CheckoutMetricSource,
    WalletsMetricSource,
    EventsMetricSource,
    ApiRequestsMetricSource,
  ],
})
export class PlatformMetricsModule {}
