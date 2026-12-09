import { fromScaled, toScaled } from '@/platform-metrics/metric-math';
import type { MetricPeriod } from '@/platform-metrics/metric-day';
import {
  METRIC_SOURCE,
  SUMMARY_GROUPS,
} from '@/platform-metrics/platform-metrics.constants';
import type { PeriodRow } from '@/platform-metrics/platform-metrics.repository';

/**
 * The monthly and annual summaries, built from a period's summed rows. Pure:
 * the spec pins every figure's arithmetic. USD figures are mainnet only (a
 * source stores test-network rows with their network, never a USD value for
 * them) and are strings with two decimals; counts are numbers; exact token
 * amounts are decimal strings.
 */

/** A figure counted distinct per day (visitors, devices, active wallets): its daily average and peak. */
export interface DailyDistinct {
  dailyAverage: number;
  peak: number;
  /** Days with a value, the average's divisor. */
  days: number;
}

/** Records of one group, split by network. */
export interface ActivityGroup {
  created: Record<string, number>;
  completed: Record<string, number>;
  /** `{network}:{status}`. */
  byStatus: Record<string, number>;
}

export interface SummaryFigures {
  /**
   * Every attempt on mainnet in USD, whatever became of it (product owner: an
   * attempted payment counts as volume), and the completed part of it.
   */
  volume: {
    attemptedUsd: string;
    completedUsd: string;
    bySource: Record<string, { attemptedUsd: string; completedUsd: string }>;
    /** Groups with an amount no price covers (counted, not valued). */
    unpriced: number;
  };
  /** Value Cosmos wallets moved on Stellar. */
  onChain: {
    usdMoved: string;
    transfers: number;
    operations: number;
    movedByAsset: Record<string, string>;
    activeWallets: DailyDistinct;
  };
  activity: Record<string, ActivityGroup>;
  wallets: {
    accountsCreated: number;
    accountsBy: Record<string, number>;
    backupsCreated: number;
    addressesRecorded: Record<string, number>;
    aliasesCreated: number;
    walletAppsCreated: Record<string, number>;
    walletAppUsersCreated: number;
    accountsTotal: number | null;
    aliasesTotal: number | null;
  };
  api: {
    requests: number;
    byStatusClass: Record<string, number>;
    byResource: Record<string, number>;
    consumers: DailyDistinct;
    bridgeTransfers: number;
  };
  events: {
    events: number;
    byType: Record<string, number>;
    byPlatform: Record<string, number>;
    bySource: Record<string, number>;
    devices: DailyDistinct;
    sessions: DailyDistinct;
  };
  packageDownloads: { downloads: number; byPackage: Record<string, number> };
  webTraffic: {
    requests: number;
    pageViews: number;
    visits: number;
    bytes: number;
    threats: number;
    uniqueVisitors: DailyDistinct;
    byZone: Record<
      string,
      { requests: number; pageViews: number; visits: number }
    >;
  };
}

/** Where a source stands for the period. */
export interface SourceCoverage {
  /** Last day it completed, or null before its first run. */
  through: string | null;
  /** `complete`: through the period's end; `partial`: not yet; `disabled`: not configured here. */
  status: 'complete' | 'partial' | 'disabled';
}

export interface PlatformMetricsSummary {
  period: string;
  from: string;
  to: string;
  /** A closed period's summary is frozen once (`platform_metric_snapshot`) and served as stored. */
  frozen: boolean;
  frozenAt: string | null;
  current: SummaryFigures;
  previous: SummaryFigures;
  previousPeriod: string;
  coverage: Record<string, SourceCoverage>;
}

/** The rows of one period, indexed for the figures. */
class PeriodIndex {
  private readonly rows = new Map<string, PeriodRow[]>();

  constructor(rows: readonly PeriodRow[]) {
    for (const row of rows) {
      const key = `${row.source}\u0000${row.metric}`;
      const list = this.rows.get(key) ?? [];
      list.push(row);
      this.rows.set(key, list);
    }
  }

  of(source: string, metric: string): PeriodRow[] {
    return this.rows.get(`${source}\u0000${metric}`) ?? [];
  }

  /** The sources with a row of `metric`. */
  sourcesWith(metric: string): string[] {
    const out = new Set<string>();
    for (const key of this.rows.keys()) {
      const [source, m] = key.split('\u0000');
      if (m === metric) out.add(source);
    }
    return [...out].sort();
  }

  /** Exact sum over every dimension. */
  total(source: string, metric: string): bigint {
    return this.of(source, metric).reduce((s, r) => s + toScaled(r.sum), 0n);
  }

  count(source: string, metric: string): number {
    return toNumber(this.total(source, metric));
  }

  /** Per dimension, summed (`key` maps a dimension to the bucket it adds to). */
  by(
    source: string,
    metric: string,
    key: (dimension: string) => string = (d) => d,
  ): Record<string, number> {
    const out: Record<string, number> = {};
    for (const row of this.of(source, metric)) {
      const k = key(row.dimension);
      out[k] = (out[k] ?? 0) + toNumber(toScaled(row.sum));
    }
    return sortKeys(out);
  }

  /** Daily average and peak of a figure counted distinct per day (dimension ''). */
  distinct(source: string, metric: string): DailyDistinct {
    const row = this.of(source, metric).find((r) => r.dimension === '');
    if (!row || row.days === 0) return { dailyAverage: 0, peak: 0, days: 0 };
    return {
      dailyAverage: round2(Number(row.sum) / row.days),
      peak: Number(row.max),
      days: row.days,
    };
  }

  /** The last day's value of a gauge, or null when the period has none. */
  gauge(source: string, metric: string): number | null {
    const row = this.of(source, metric).find((r) => r.dimension === '');
    return row ? Number(row.last) : null;
  }
}

/** The figures of a period's rows. */
export function summaryFigures(rows: readonly PeriodRow[]): SummaryFigures {
  const index = new PeriodIndex(rows);
  return {
    volume: volumeOf(index),
    onChain: onChainOf(index),
    activity: activityOf(index),
    wallets: walletsOf(index),
    api: {
      requests: index.count(METRIC_SOURCE.api, 'requests'),
      byStatusClass: index.by(METRIC_SOURCE.api, 'requests'),
      byResource: index.by(METRIC_SOURCE.api, 'requests_by_resource'),
      consumers: index.distinct(METRIC_SOURCE.api, 'consumers'),
      bridgeTransfers: index.count(METRIC_SOURCE.api, 'cctp_submits'),
    },
    events: {
      events: index.count(METRIC_SOURCE.events, 'events'),
      byType: index.by(METRIC_SOURCE.events, 'events'),
      byPlatform: index.by(METRIC_SOURCE.events, 'events_by_platform'),
      bySource: index.by(METRIC_SOURCE.events, 'events_by_source'),
      devices: index.distinct(METRIC_SOURCE.events, 'devices'),
      sessions: index.distinct(METRIC_SOURCE.events, 'sessions'),
    },
    packageDownloads: {
      downloads: index.count(METRIC_SOURCE.packages, 'downloads'),
      byPackage: index.by(METRIC_SOURCE.packages, 'downloads'),
    },
    webTraffic: webOf(index),
  };
}

function volumeOf(index: PeriodIndex): SummaryFigures['volume'] {
  const sources = [
    ...new Set([
      ...index.sourcesWith('attempted_usd'),
      ...index.sourcesWith('completed_usd'),
    ]),
  ].sort();
  let attempted = 0n;
  let completed = 0n;
  let unpriced = 0;
  const bySource: SummaryFigures['volume']['bySource'] = {};
  for (const source of sources) {
    const a = index.total(source, 'attempted_usd');
    const c = index.total(source, 'completed_usd');
    attempted += a;
    completed += c;
    unpriced += index.count(source, 'unpriced');
    bySource[source] = { attemptedUsd: usd(a), completedUsd: usd(c) };
  }
  return {
    attemptedUsd: usd(attempted),
    completedUsd: usd(completed),
    bySource,
    unpriced,
  };
}

function onChainOf(index: PeriodIndex): SummaryFigures['onChain'] {
  const source = METRIC_SOURCE.stellarWallets;
  const movedByAsset: Record<string, string> = {};
  for (const row of index.of(source, 'moved_amount')) {
    movedByAsset[row.dimension] = fromScaled(
      toScaled(movedByAsset[row.dimension] ?? '0') + toScaled(row.sum),
    );
  }
  return {
    usdMoved: usd(index.total(source, 'usd_moved')),
    transfers: index.count(source, 'transfers'),
    operations: index.count(source, 'operations'),
    movedByAsset: sortKeys(movedByAsset),
    activeWallets: index.distinct(source, 'active_wallets'),
  };
}

/** The network a record dimension starts with (`public:stellar` is mainnet). */
const networkOf = (dimension: string) => dimension.split(':')[0] || 'public';

/** `{network}:{...}:{status}` read as `{network}:{status}`. */
const networkStatusOf = (dimension: string) => {
  const parts = dimension.split(':');
  return `${parts[0]}:${parts[parts.length - 1]}`;
};

function activityOf(index: PeriodIndex): Record<string, ActivityGroup> {
  const groupOf = (source: string) =>
    Object.entries(SUMMARY_GROUPS).find(([, sources]) =>
      sources.includes(source),
    )?.[0] ?? 'other';
  const out: Record<string, ActivityGroup> = {};
  for (const group of Object.keys(SUMMARY_GROUPS)) {
    out[group] = { created: {}, completed: {}, byStatus: {} };
  }
  for (const source of index.sourcesWith('created')) {
    const group = (out[groupOf(source)] ??= {
      created: {},
      completed: {},
      byStatus: {},
    });
    addInto(group.created, index.by(source, 'created', networkOf));
    addInto(group.completed, index.by(source, 'completed', networkOf));
    addInto(group.byStatus, index.by(source, 'by_status', networkStatusOf));
  }
  for (const group of Object.values(out)) {
    group.created = sortKeys(group.created);
    group.completed = sortKeys(group.completed);
    group.byStatus = sortKeys(group.byStatus);
  }
  return out;
}

function walletsOf(index: PeriodIndex): SummaryFigures['wallets'] {
  const source = METRIC_SOURCE.wallets;
  return {
    accountsCreated: index.count(source, 'accounts_created'),
    accountsBy: index.by(source, 'accounts_created'),
    backupsCreated: index.count(source, 'backups_created'),
    addressesRecorded: index.by(source, 'addresses_recorded'),
    aliasesCreated: index.count(source, 'aliases_created'),
    walletAppsCreated: index.by(source, 'wallet_apps_created'),
    walletAppUsersCreated: index.count(source, 'wallet_app_users_created'),
    accountsTotal: index.gauge(source, 'accounts_total'),
    aliasesTotal: index.gauge(source, 'aliases_total'),
  };
}

function webOf(index: PeriodIndex): SummaryFigures['webTraffic'] {
  const source = METRIC_SOURCE.web;
  const requests = index.by(source, 'requests');
  const pageViews = index.by(source, 'page_views');
  const visits = index.by(source, 'visits');
  const zones = [
    ...new Set([...Object.keys(requests), ...Object.keys(pageViews)]),
  ].sort();
  // Visitors are distinct per zone and day: the average adds the zones
  // together, the peak is the largest single zone-day.
  const perDay = index.of(source, 'unique_visitors');
  const visitorsDays = Math.max(0, ...perDay.map((r) => r.days));
  const visitorsSum = perDay.reduce((s, r) => s + Number(r.sum), 0);
  return {
    requests: index.count(source, 'requests'),
    pageViews: index.count(source, 'page_views'),
    visits: index.count(source, 'visits'),
    bytes: index.count(source, 'bytes'),
    threats: index.count(source, 'threats'),
    uniqueVisitors: {
      dailyAverage: visitorsDays ? round2(visitorsSum / visitorsDays) : 0,
      peak: Math.max(0, ...perDay.map((r) => Number(r.max))),
      days: visitorsDays,
    },
    byZone: Object.fromEntries(
      zones.map((zone) => [
        zone,
        {
          requests: requests[zone] ?? 0,
          pageViews: pageViews[zone] ?? 0,
          visits: visits[zone] ?? 0,
        },
      ]),
    ),
  };
}

/** The summary of `period` beside `previous`, with each source's coverage. */
export function buildSummary(input: {
  period: MetricPeriod;
  previous: MetricPeriod;
  rows: readonly PeriodRow[];
  previousRows: readonly PeriodRow[];
  coverage: Record<string, SourceCoverage>;
}): PlatformMetricsSummary {
  return {
    period: input.period.period,
    from: input.period.from,
    to: input.period.to,
    frozen: false,
    frozenAt: null,
    current: summaryFigures(input.rows),
    previous: summaryFigures(input.previousRows),
    previousPeriod: input.previous.period,
    coverage: input.coverage,
  };
}

function addInto(
  target: Record<string, number>,
  values: Record<string, number>,
): void {
  for (const [k, v] of Object.entries(values)) target[k] = (target[k] ?? 0) + v;
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b)),
  );
}

function toNumber(scaled: bigint): number {
  return Number(fromScaled(scaled));
}

/** A USD sum with two decimals, rounded half up. */
function usd(scaled: bigint): string {
  const cents = (scaled + 50_000_000n) / 100_000_000n;
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const text = `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
