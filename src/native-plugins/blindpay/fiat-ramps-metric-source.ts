import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { BLINDPAY_COMPLETED_STATUS } from '@/native-plugins/blindpay/blindpay.constants';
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

/** The dollar tokens a payin delivers or a payout spends, valued at 1. */
const DOLLAR_TOKENS = ['USDC', 'USDT'];

/**
 * The `blindpay` plugin's share of the platform metrics (`fiat_ramps`): bank
 * payins and payouts by the day they were created, kind (`payin`, `payout`)
 * and current status; the `prod` instance is mainnet, `dev` the test network.
 * Valued on the stablecoin side, in the partner's minor units (cents): what a
 * payin delivers (`receiverAmount`), what a payout spends (`senderAmount`).
 * The local money side is never summed, its currencies differ.
 */
@Injectable()
export class FiatRampsMetricSource extends RecordSource {
  readonly key = 'fiat_ramps';

  constructor(
    private readonly prisma: PrismaService,
    registry: PlatformMetricSources,
  ) {
    super(registry);
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const branch = (
      table: string,
      kind: string,
      dollarColumn: string,
    ) => Prisma.sql`
      SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
             CASE WHEN "environment" = 'prod' THEN 'public' ELSE 'testnet' END AS "network",
             ${kind}::text AS "kind",
             COALESCE("status", 'pending') AS "status",
             COUNT(*) AS "count",
             COALESCE("status", '') = ${BLINDPAY_COMPLETED_STATUS} AS "completed",
             SUM(CASE WHEN upper(COALESCE("token", '')) IN (${Prisma.join(DOLLAR_TOKENS)})
                       AND ${Prisma.raw(`"${dollarColumn}"`)} ~ '^[0-9]+$'
                      THEN ${Prisma.raw(`"${dollarColumn}"`)}::numeric END)::text AS "minor"
      FROM ${Prisma.raw(`"${table}"`)}
      WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
      GROUP BY 1, 2, 3, 4, 6`;
    const rows = await this.prisma.$queryRaw<FiatRampGroupRow[]>(Prisma.sql`
      ${branch('payin', 'payin', 'receiverAmount')}
      UNION ALL
      ${branch('payout', 'payout', 'senderAmount')}`);
    return {
      points: statusGroupPoints(
        rows.map(({ minor, ...row }) => ({
          ...row,
          usd: minorUnitsToDollars(minor),
        })),
      ),
      completedThrough: to,
    };
  }
}

/** A group of payins or payouts, its dollar side still in the partner's minor units. */
export interface FiatRampGroupRow extends Omit<StatusGroupRow, 'usd'> {
  /** `SUM` of the cents, or null when no row of the group is in a dollar token. */
  minor: string | null;
}

/** Cents as dollars, exactly (`12345` is `123.45`); null stays null. */
export function minorUnitsToDollars(minor: string | null): string | null {
  if (minor === null || !/^\d+$/.test(minor)) return null;
  const padded = minor.padStart(3, '0');
  const dollars = `${padded.slice(0, -2)}.${padded.slice(-2)}`;
  return dollars.replace(/^0+(?=\d)/, '');
}
