import {
  usdPricer,
  type SettledAsset,
  type UsdPricer,
} from '@/analytics/usd-prices';
import { MAX_TOKEN_DECIMALS } from '@/chains/chains.constants';
import { formatNumericAmount } from '@/common/money';
import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import type { NearIntentsToken } from '@/near-intents/near-intents.types';
import { USD_STABLE_SYMBOLS } from '@/platform-metrics/platform-metrics.constants';
import { USDT0_ASSET_CODE, USDT0_ISSUER } from '@/usdt0/usdt0.constants';

/**
 * How the platform metrics value an amount in USD, so a figure can be computed
 * again later and come out the same:
 *
 *   - a USD stablecoin (`USD_STABLE_SYMBOLS`) at exactly 1, but only the token the
 *     market lists under that symbol on its chain (matched by its contract on
 *     mainnet, on Stellar its code AND issuer): a look-alike is never valued;
 *   - a chain's coin at its price stored for THAT day (XLM from the Stellar DEX,
 *     SOL / ETH / BTC from the reference list), never today's;
 *   - anything else not at all: it is counted as unpriced.
 *
 * The matching itself is the dashboard's (`usdPricer`), fed a token list whose
 * prices are replaced by the ones above. Mainnet only: test-network amounts are
 * stored but never valued.
 */

/** Stellar's two dollar tokens by code and issuer, whether or not the market lists them. */
const STELLAR_DOLLARS: readonly NearIntentsToken[] = [
  {
    assetId: 'platform-metrics:stellar-usdc',
    decimals: 7,
    blockchain: 'stellar',
    symbol: USDC_ASSET_CODE,
    contractAddress: USDC_ISSUER,
  },
  {
    assetId: 'platform-metrics:stellar-usdt0',
    decimals: 7,
    blockchain: 'stellar',
    symbol: USDT0_ASSET_CODE,
    contractAddress: USDT0_ISSUER,
  },
];

/** XLM itself, for a day's price whether or not the market lists the coin. */
const STELLAR_XLM: NearIntentsToken = {
  assetId: 'platform-metrics:stellar-xlm',
  decimals: 7,
  blockchain: 'stellar',
  symbol: 'XLM',
};

const STABLES = new Set<string>(USD_STABLE_SYMBOLS);

/** A token code as a dimension may carry it; anything else is reported as `other`. */
const ASSET_CODE_RE = /^[A-Z0-9.]{1,16}$/;

/** `tokens` with each price replaced by the metrics' own (or none). */
export function metricTokens(
  tokens: readonly NearIntentsToken[],
  dayPrices: Readonly<Record<string, number>>,
): NearIntentsToken[] {
  const listed = tokens.map((token) => ({
    ...token,
    price: metricPrice(token, dayPrices),
  }));
  const missing: NearIntentsToken[] = STELLAR_DOLLARS.filter(
    (dollar) =>
      !listed.some(
        (t) =>
          t.blockchain === dollar.blockchain &&
          t.contractAddress === dollar.contractAddress &&
          t.symbol.toUpperCase() === dollar.symbol,
      ),
  ).map((dollar) => ({ ...dollar, price: 1 }));
  const xlmListed = listed.some(
    (t) => t.blockchain === STELLAR_XLM.blockchain && !t.contractAddress,
  );
  if (!xlmListed) {
    missing.push({
      ...STELLAR_XLM,
      price: metricPrice(STELLAR_XLM, dayPrices),
    });
  }
  return [...listed, ...missing];
}

function metricPrice(
  token: NearIntentsToken,
  dayPrices: Readonly<Record<string, number>>,
): number | undefined {
  const symbol = token.symbol.trim().toUpperCase();
  if (token.contractAddress) return STABLES.has(symbol) ? 1 : undefined;
  const price = dayPrices[symbol];
  return price !== undefined && price > 0 ? price : undefined;
}

/** The mainnet pricer of one day. */
export function metricPricer(
  tokens: readonly NearIntentsToken[],
  dayPrices: Readonly<Record<string, number>>,
): UsdPricer {
  return usdPricer(metricTokens(tokens, dayPrices), 'public');
}

/** A summed amount of one asset, as the sources' queries return it. */
export interface AmountRow extends SettledAsset {
  /** `SUM(...)::text`, or null when nothing was summed. */
  amount: string | null;
  count: number;
}

/** What `rows` are worth: the priced value, and how many rows no price covers. */
export function valueAmounts(
  rows: readonly AmountRow[],
  pricer: UsdPricer,
): { usd: number; unpriced: number } {
  let usd = 0;
  let unpriced = 0;
  for (const row of rows) {
    if (row.amount === null) continue;
    const price = pricer(row);
    if (price === null) {
      unpriced += row.count;
      continue;
    }
    usd += Number(formatNumericAmount(row.amount, MAX_TOKEN_DECIMALS)) * price;
  }
  return { usd, unpriced };
}

/**
 * The asset an amount dimension names: its code when the pricer knows the token
 * (so `USDC` is Circle's), `other` when it does not. A test-network token keeps
 * its code: nothing there is valued, and nothing there is worth impersonating.
 */
export function assetLabel(
  row: SettledAsset,
  network: string,
  pricer: UsdPricer,
): string {
  const code = row.asset.trim().toUpperCase();
  if (!ASSET_CODE_RE.test(code)) return 'other';
  if (network !== 'public') return code;
  return pricer(row) === null ? 'other' : code;
}
