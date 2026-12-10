/**
 * Tuning and policy for the platform metrics (`src/platform-metrics/`): the daily
 * snapshots a yearly "wrapped" and the monthly and annual summaries read.
 *
 * Product owner, 2026-12-08: this year's figures had to be dug out by hand and
 * some were already gone (web traffic is kept about 30 days upstream, the request
 * and event logs are pruned by retention), so the server snapshots them every day
 * from now on. Aggregates only: no address, hash, consumer id or IP is ever
 * written to a figure, a log line or an answer.
 */

/**
 * The first day every source backfills from on its first run. Sources whose
 * history is shorter (web traffic, the pruned logs) start where theirs does.
 */
export const PLATFORM_METRICS_START_DAY = '2026-01-01';

// ── Sources ─────────────────────────────────────────────────────────────────

/**
 * The source keys of the core's own sources, as stored in `platform_metric_daily.source`.
 * A native plugin's sources carry their own key (`fiat_ramps`, `p2p_ramps`,
 * `protected_payments`), registered through `PlatformMetricSources`.
 */
export const METRIC_SOURCE = {
  prices: 'prices',
  packages: 'packages',
  web: 'web',
  payments: 'payments',
  swaps: 'swaps',
  liquidity: 'liquidity',
  checkout: 'checkout',
  wallets: 'wallets',
  events: 'events',
  api: 'api',
  stellarWallets: 'stellar_wallets',
} as const;

/**
 * Completed days a source computes again on each run (0: only new days), for
 * data that lands late. A day past its window is final: it is never recomputed,
 * which is also what keeps a source whose upstream forgets (web traffic, the
 * pruned logs) from overwriting a good figure with a partial one.
 *
 * - A day's DEX trades are final once it is over; a coin's reference price can
 *   only be read for the day just ended.
 * - The package registry publishes a day's downloads some hours after it ends,
 *   so the day read right after midnight may still be short or 0.
 * - Records of this database change status after the day they were created on (a
 *   swap settles, a payment link expires), so their status counts are taken again
 *   for a week.
 * - Web traffic analytics settle within hours of the day's end.
 * - The two logs are counted by the time a row was written, which never changes.
 */
export const REFRESH_DAYS = {
  prices: 0,
  packages: 3,
  web: 2,
  records: 7,
  logs: 0,
} as const;

/**
 * The packages whose daily downloads are kept. `@cosmosapp/pay_mcp` is not
 * published yet: the registry answers 404 for it, which is "no data", not an error.
 */
export const PACKAGE_DOWNLOADS_PACKAGES = [
  '@cosmosapp/pay_sdk',
  '@cosmosapp/stellar-metamask-adapter',
  '@cosmosapp/stellar-snap',
  '@cosmosapp/pay_mcp',
] as const;

/** The package registry's public downloads API (no key). */
export const PACKAGE_DOWNLOADS_API_URL = 'https://api.npmjs.org';

/** The registry's range endpoint refuses spans past 18 months; a backfill asks for less. */
export const PACKAGE_DOWNLOADS_MAX_RANGE_DAYS = 365;

/** Bounds every call to the package registry and the web traffic API. */
export const METRICS_HTTP_TIMEOUT_MS = 20_000;

/** The web traffic API (Cloudflare's REST and GraphQL Analytics endpoints). */
export const WEB_TRAFFIC_API_URL = 'https://api.cloudflare.com/client/v4';

/**
 * How far back the web traffic API is asked on a first run when it does not say
 * its own limit: the free plan keeps about 30 days of daily zone analytics.
 */
export const WEB_TRAFFIC_DEFAULT_LOOKBACK_DAYS = 30;

/** Rows a daily zone query returns at most (one per day, so above `WEB_TRAFFIC_QUERY_DAYS`). */
export const WEB_TRAFFIC_PAGE_SIZE = 400;

/**
 * Days one daily zone query spans: a plan with a longer history than the free
 * one may still cap the span of a single query.
 */
export const WEB_TRAFFIC_QUERY_DAYS = 31;

/**
 * The coins whose reference price (the market's token list, read once a day) is
 * stored beside XLM's DEX price, each with the market's code for its home chain:
 * ETH is also the coin of every rollup, and only one listing is its price. The
 * list has no history, so these start on the first run: earlier days leave
 * those coins unvalued.
 */
export const REFERENCE_PRICE_COINS: Record<string, string> = {
  SOL: 'sol',
  ETH: 'eth',
  BTC: 'btc',
};

/**
 * XLM's daily price is the volume-weighted average of the day's XLM/USDC trades
 * on the Stellar DEX (Horizon's trade aggregations, one bucket per UTC day). A
 * day with no trade takes the last day's price; the lookback is how far back a
 * run looks for that last price.
 */
export const XLM_PRICE_LOOKBACK_DAYS = 7;

/** Horizon's trade aggregation bucket of one day, and its page limit. */
export const XLM_PRICE_RESOLUTION_MS = 86_400_000;
export const XLM_PRICE_PAGE_LIMIT = 200;

/**
 * Symbols valued at one dollar when the token is the one the market lists under
 * that symbol on its chain (matched by contract on mainnet, `usdPricer`): a
 * look-alike from another issuer is never valued.
 */
export const USD_STABLE_SYMBOLS = ['USDC', 'USDT', 'USDT0'] as const;

/**
 * How the summary groups the sources that count records (`created`, `completed`,
 * `by_status`). A source in no group (a plugin added later) is reported under
 * `other`. Checkout sessions are a group of their own: each one pays through a
 * payment intent, which the payments already count (and value).
 */
export const SUMMARY_GROUPS: Record<string, readonly string[]> = {
  payments: [METRIC_SOURCE.payments],
  checkoutSessions: [METRIC_SOURCE.checkout],
  swaps: [METRIC_SOURCE.swaps, METRIC_SOURCE.liquidity],
  ramps: ['fiat_ramps', 'p2p_ramps'],
  protectedPayments: ['protected_payments'],
};

/**
 * The USDC bridge's submit route (`src/cctp/`): the bridge keeps no table, so an
 * accepted submit in the access log is the one count of its transfers.
 */
export const CCTP_SUBMIT_PATH = '/v1/cctp/transfers/submit';

/** The longest series `GET /v1/admin/metrics/daily` answers in one call. */
export const METRICS_SERIES_MAX_DAYS = 1_100;

/** Top values kept per day for a client-reported dimension (event types), the rest summed as `other`. */
export const MAX_REPORTED_DIMENSIONS = 50;

/** A client-reported dimension value kept as is; anything else is counted as `other`. */
export const REPORTED_DIMENSION_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

// ── Job ─────────────────────────────────────────────────────────────────────

/**
 * How long one run may hold the job: another replica takes over a run that died
 * (a killed pod) once it is past. A run checks its budget so it ends well before.
 */
export const PLATFORM_METRICS_LEASE_MS = 45 * 60_000;

/**
 * Days after a period closes when its summary is frozen even though a source is
 * still behind (one that failed for days, or is not configured yet): a published
 * figure must stop moving at some point.
 */
export const FREEZE_GRACE_DAYS = 3;

// ── On-chain value moved by Cosmos wallets (Stellar, through Horizon) ───────

/**
 * The first mainnet ledger closed in 2026 (60559444 closed at 2026-01-01T00:00:02Z,
 * the one before it at 2025-12-31T23:59:56Z; read from Horizon on 2026-12-09). A
 * wallet's scan starts at its first operation: a paging token is the operation's
 * TOID, `ledger << 32` and up, so no operation before 2026 is ever fetched.
 */
export const STELLAR_FLOWS_START_LEDGER = 60_559_444n;

/**
 * How long after midnight UTC the scan treats the day before as over: Horizon
 * ingests a ledger a few seconds after it closes, so an operation of 23:59:59
 * may not be listed yet at 00:00:05.
 */
export const STELLAR_FLOWS_SETTLE_MS = 10 * 60_000;

/** Operations per Horizon page (its maximum). */
export const STELLAR_FLOWS_PAGE_LIMIT = 200;

/** The pause between two Horizon calls: one scan, one call at a time, never a burst. */
export const STELLAR_FLOWS_PAGE_DELAY_MS = 250;

/**
 * Horizon pages one run reads at most, checked at day boundaries only so a wallet's
 * day is never split between two runs. About 15 minutes at the delay above; a
 * backfill larger than that goes on at the next tick.
 */
export const STELLAR_FLOWS_MAX_PAGES_PER_RUN = 1_500;

/** Waits before each retry of a Horizon call answered 429 or 5xx (or not at all). */
export const STELLAR_FLOWS_RETRY_DELAYS_MS = [1_000, 4_000, 15_000] as const;

/**
 * The smallest amount received from outside the set that counts, per valued asset.
 * Address poisoning sends 0 or near-0 amounts from look-alike addresses; below this a
 * transfer neither counts as moved value nor makes the receiving wallet active. A
 * wallet's OWN sends always count (except an amount of 0).
 */
export const STELLAR_FLOWS_MIN_RECEIVED: Record<string, string> = {
  USDC: '0.01',
  USDT0: '0.01',
  XLM: '0.1',
};
