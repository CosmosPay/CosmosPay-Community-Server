import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import {
  PlatformMetricSources,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  statusGroupPoints,
  type StatusGroupRow,
} from '@/platform-metrics/sources/record-points';
import { RecordSource } from '@/platform-metrics/sources/record-source';
import { PrismaService } from '@/prisma/prisma.service';

/** The statuses in which the funds left the contract to the parties. */
const PAID_OUT = ['RELEASED', 'RESOLVED'];

/**
 * The `trustless-work` plugin's share of the platform metrics
 * (`protected_payments`): protected payments by the day they were created and
 * current status, kind `protected_payment`. Completed once the funds were
 * released to the merchant or split by a resolution. Valued at 1 when the
 * asset is Circle's USDC (code AND issuer).
 */
@Injectable()
export class ProtectedPaymentsMetricSource extends RecordSource {
  readonly key = 'protected_payments';

  constructor(
    private readonly prisma: PrismaService,
    registry: PlatformMetricSources,
  ) {
    super(registry);
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const rows = await this.prisma.$queryRaw<StatusGroupRow[]>(Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day", "network",
             'protected_payment' AS "kind", "status"::text AS "status",
             COUNT(*) AS "count",
             "status"::text IN (${Prisma.join(PAID_OUT)}) AS "completed",
             SUM(CASE WHEN "asset" = ${USDC_ASSET_CODE} AND "assetIssuer" = ${USDC_ISSUER}
                       AND "amount" ~ '^[0-9]+(\\.[0-9]+)?$'
                      THEN "amount"::numeric END)::text AS "usd"
      FROM "protected_payment"
      WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
      GROUP BY 1, 2, 3, 4, 6`);
    return { points: statusGroupPoints(rows), completedThrough: to };
  }
}
