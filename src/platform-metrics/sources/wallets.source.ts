import { Injectable } from '@nestjs/common';
import { Prisma } from '@generated/prisma/client';
import { toCount } from '@/common/money';
import { daysBetween } from '@/platform-metrics/metric-day';
import {
  PlatformMetricSources,
  type MetricPoint,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import { METRIC_SOURCE } from '@/platform-metrics/platform-metrics.constants';
import { RecordSource } from '@/platform-metrics/sources/record-source';
import { PrismaService } from '@/prisma/prisma.service';
import { COSMOS_REALM } from '@/wallet-apps/wallet-apps.constants';

/** A count of one day and one dimension. */
export interface WalletCountRow {
  day: string;
  dimension: string;
  count: bigint | number;
}

/**
 * Who holds a Cosmos wallet, by the day each row was created:
 *
 *   - `accounts_created` per `{realm}:{METHOD}:{chain}`, the realm being
 *     `cosmos` (the Cosmos Pay Wallet) or `app` (every isolated wallet app
 *     together: an app id names a developer's organization, and a figure names
 *     none);
 *   - `backups_created` and `addresses_recorded` (a wallet's proven address on
 *     another chain) per chain, `aliases_created`, `wallet_apps_created` per
 *     mode, `wallet_app_users_created`;
 *   - `accounts_total` and `aliases_total`, the rows that existed at the end of
 *     each day (a deleted app's accounts are gone from every day it is
 *     computed again).
 */
@Injectable()
export class WalletsMetricSource extends RecordSource {
  readonly key = METRIC_SOURCE.wallets;

  constructor(
    private readonly prisma: PrismaService,
    registry: PlatformMetricSources,
  ) {
    super(registry);
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const created = (table: string, dimension: Prisma.Sql) =>
      this.prisma.$queryRaw<WalletCountRow[]>(Prisma.sql`
        SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS "day",
               ${dimension} AS "dimension", COUNT(*) AS "count"
        FROM ${Prisma.raw(`"${table}"`)}
        WHERE "createdAt" >= ${from}::date AND "createdAt" < ${to}::date + 1
        GROUP BY 1, 2`);
    const before = async (table: string) => {
      const [row] = await this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
        SELECT COUNT(*) AS "count" FROM ${Prisma.raw(`"${table}"`)}
        WHERE "createdAt" < ${from}::date`);
      return toCount(row?.count);
    };

    const accounts = await created(
      'wallet_account',
      Prisma.sql`(CASE WHEN "realm" = ${COSMOS_REALM} THEN 'cosmos' ELSE 'app' END) || ':' || "method"::text || ':' || "chain"`,
    );
    const backups = await created('wallet_backup', Prisma.sql`"chain"`);
    const addresses = await created(
      'wallet_account_address',
      Prisma.sql`"chain"`,
    );
    const aliases = await created('alias', Prisma.sql`''`);
    const apps = await created('wallet_app', Prisma.sql`lower("mode"::text)`);
    const appUsers = await created('wallet_app_user', Prisma.sql`''`);

    return {
      points: [
        ...countPoints('accounts_created', accounts),
        ...countPoints('backups_created', backups),
        ...countPoints('addresses_recorded', addresses),
        ...countPoints('aliases_created', aliases),
        ...countPoints('wallet_apps_created', apps),
        ...countPoints('wallet_app_users_created', appUsers),
        ...runningTotals(
          'accounts_total',
          await before('wallet_account'),
          accounts,
          from,
          to,
        ),
        ...runningTotals(
          'aliases_total',
          await before('alias'),
          aliases,
          from,
          to,
        ),
      ],
      completedThrough: to,
    };
  }
}

function countPoints(
  metric: string,
  rows: readonly WalletCountRow[],
): MetricPoint[] {
  return rows.map((row) => ({
    day: row.day,
    metric,
    dimension: row.dimension,
    value: toCount(row.count),
  }));
}

/**
 * The rows existing at the end of each day from `from` to `to`: those created
 * before `from`, plus each day's creations. Every day gets a value, quiet ones
 * included, since the summary reads a period's last one.
 */
export function runningTotals(
  metric: string,
  before: number,
  created: readonly WalletCountRow[],
  from: string,
  to: string,
): MetricPoint[] {
  const perDay = new Map<string, number>();
  for (const row of created) {
    perDay.set(row.day, (perDay.get(row.day) ?? 0) + toCount(row.count));
  }
  let total = before;
  return daysBetween(from, to).map((day) => {
    total += perDay.get(day) ?? 0;
    return { day, metric, dimension: '', value: total };
  });
}
