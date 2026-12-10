import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Asset } from '@stellar/stellar-sdk';
import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import { NearIntentsClient } from '@/near-intents/near-intents.client';
import type { NearIntentsToken } from '@/near-intents/near-intents.types';
import {
  addDays,
  dayOf,
  dayStart,
  daysBetween,
} from '@/platform-metrics/metric-day';
import {
  PlatformMetricSources,
  type MetricPoint,
  type PlatformMetricSource,
  type SourceCollection,
} from '@/platform-metrics/platform-metric-sources';
import {
  METRIC_SOURCE,
  PLATFORM_METRICS_START_DAY,
  REFERENCE_PRICE_COINS,
  REFRESH_DAYS,
  XLM_PRICE_LOOKBACK_DAYS,
  XLM_PRICE_PAGE_LIMIT,
  XLM_PRICE_RESOLUTION_MS,
} from '@/platform-metrics/platform-metrics.constants';
import { StellarService } from '@/stellar/stellar.service';

/** One daily bucket of Horizon's trade aggregations, as far as it is read. */
export interface DailyTrade {
  timestamp: number | string;
  avg: string;
}

/**
 * The daily USD prices the other sources value amounts with (`usd`, one row per
 * symbol): XLM from the Stellar DEX for every day since the start (so a backfill
 * values each day at that day's price), and SOL, ETH and BTC from the market's
 * reference list for the day just ended only (it keeps no history).
 */
@Injectable()
export class PricesMetricSource implements PlatformMetricSource, OnModuleInit {
  private readonly logger = new Logger(PricesMetricSource.name);
  readonly key = METRIC_SOURCE.prices;
  readonly refreshDays = REFRESH_DAYS.prices;

  constructor(
    private readonly stellar: StellarService,
    private readonly nearIntents: NearIntentsClient,
    private readonly registry: PlatformMetricSources,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  disabledReason(): string | null {
    return null;
  }

  firstDay(): string {
    return PLATFORM_METRICS_START_DAY;
  }

  async collect(from: string, to: string): Promise<SourceCollection> {
    const trades = await this.xlmTrades(
      addDays(from, -XLM_PRICE_LOOKBACK_DAYS),
      to,
    );
    const points = xlmPricePoints(trades, from, to);
    const yesterday = addDays(dayOf(new Date()), -1);
    if (to === yesterday) points.push(...(await this.referencePrices(to)));
    return { points, completedThrough: to };
  }

  /** Every daily XLM/USDC bucket from `from` to `to`, oldest first, page by page. */
  private async xlmTrades(from: string, to: string): Promise<DailyTrade[]> {
    const server = this.stellar.server('public');
    const xlm = Asset.native();
    const usdc = new Asset(USDC_ASSET_CODE, USDC_ISSUER);
    const out: DailyTrade[] = [];
    let page = await server
      .tradeAggregation(
        xlm,
        usdc,
        dayStart(from).getTime(),
        dayStart(addDays(to, 1)).getTime(),
        XLM_PRICE_RESOLUTION_MS,
        0,
      )
      .order('asc')
      .limit(XLM_PRICE_PAGE_LIMIT)
      .call();
    for (;;) {
      out.push(...page.records);
      if (page.records.length < XLM_PRICE_PAGE_LIMIT) return out;
      page = await page.next();
    }
  }

  /** The reference prices of the day just ended; none when the list cannot be read. */
  private async referencePrices(day: string): Promise<MetricPoint[]> {
    try {
      return referencePricePoints(await this.nearIntents.tokens(), day);
    } catch (err) {
      // XLM's history is the part a backfill needs; a missed coin price leaves
      // that coin unvalued for one day, which is better than no prices at all.
      this.logger.warn(
        `Reference prices unavailable for ${day}: ${(err as Error).message}`,
      );
      return [];
    }
  }
}

/**
 * XLM's price for every day from `from` to `to`: that day's volume-weighted
 * average, or the last earlier day's when it had no trade. A day before any
 * known price gets none.
 */
export function xlmPricePoints(
  trades: readonly DailyTrade[],
  from: string,
  to: string,
): MetricPoint[] {
  const byDay = new Map<string, string>();
  for (const trade of trades) {
    const day = dayOf(new Date(Number(trade.timestamp)));
    if (Number(trade.avg) > 0) byDay.set(day, trade.avg);
  }
  const known = [...byDay.keys()].sort();
  const points: MetricPoint[] = [];
  let last: string | undefined;
  for (const day of known) if (day < from) last = byDay.get(day);
  for (const day of daysBetween(from, to)) {
    last = byDay.get(day) ?? last;
    if (last !== undefined) {
      points.push({ day, metric: 'usd', dimension: 'XLM', value: last });
    }
  }
  return points;
}

/** Each coin's price from its home chain's listing (no contract), when listed and positive. */
export function referencePricePoints(
  tokens: readonly NearIntentsToken[],
  day: string,
): MetricPoint[] {
  return Object.entries(REFERENCE_PRICE_COINS).flatMap(([symbol, chain]) => {
    const listed = tokens.find(
      (t) =>
        t.blockchain === chain &&
        !t.contractAddress &&
        t.symbol.trim().toUpperCase() === symbol,
    );
    const price = listed?.price;
    return typeof price === 'number' && Number.isFinite(price) && price > 0
      ? [{ day, metric: 'usd', dimension: symbol, value: price.toFixed(8) }]
      : [];
  });
}
