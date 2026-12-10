import {
  Controller,
  Get,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AdminReadAuditInterceptor } from '@/admin/admin-read-audit.interceptor';
import { AdminGuard } from '@/common/guards/admin.guard';
import {
  PlatformMetricsDailyQueryDto,
  PlatformMetricsSummaryQueryDto,
} from '@/platform-metrics/dto/platform-metrics.query.dto';
import { PlatformMetricsSummaryService } from '@/platform-metrics/platform-metrics-summary.service';

/**
 * The platform's own figures for the console: a month's or a year's summary
 * beside the period before, and a source's daily series. Under the core's
 * `/v1/admin` prefix, behind the same console-only guard and read audit as the
 * rest of it, and like it excluded from the OpenAPI contract.
 */
@ApiExcludeController()
@UseInterceptors(AdminReadAuditInterceptor)
@UseGuards(AdminGuard)
@Controller({ path: 'admin/metrics', version: '1' })
export class PlatformMetricsController {
  constructor(private readonly summaries: PlatformMetricsSummaryService) {}

  @Get('summary')
  summary(@Query() q: PlatformMetricsSummaryQueryDto) {
    return this.summaries.summary(q.period, q.live?.toLowerCase() === 'true');
  }

  @Get('daily')
  daily(@Query() q: PlatformMetricsDailyQueryDto) {
    return this.summaries.series(q.source, q.metric, q.from, q.to);
  }
}
