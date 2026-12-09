import { USDC_ISSUER } from '@/cctp/cctp.constants';
import type { NearIntentsToken } from '@/near-intents/near-intents.types';
import {
  assetLabel,
  metricPricer,
  metricTokens,
  valueAmounts,
} from '@/platform-metrics/metric-valuation';
import { USDT0_ISSUER } from '@/usdt0/usdt0.constants';

const FAKE_ISSUER = 'GBFAKEISSUERFAKEISSUERFAKEISSUERFAKEISSUERFAKEISSUERXXX';

const tokens: NearIntentsToken[] = [
  {
    assetId: 'stellar-xlm',
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'XLM',
    price: 0.42,
  },
  {
    assetId: 'sol-native',
    decimals: 9,
    blockchain: 'sol',
    symbol: 'SOL',
    price: 180,
  },
  {
    assetId: 'sol-usdc',
    decimals: 6,
    blockchain: 'sol',
    symbol: 'USDC',
    contractAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    price: 0.9998,
  },
  {
    assetId: 'sol-wif',
    decimals: 6,
    blockchain: 'sol',
    symbol: 'WIF',
    contractAddress: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    price: 2,
  },
];

describe('metric valuation', () => {
  const pricer = metricPricer(tokens, { XLM: 0.3, SOL: 150 });

  it("values a coin at that day's stored price, never the list's live one", () => {
    expect(pricer({ chain: 'stellar', asset: 'XLM', issuer: null })).toBe(0.3);
    expect(pricer({ chain: 'solana', asset: 'SOL', issuer: null })).toBe(150);
    // No stored price for the day: unvalued, not today's 0.42.
    expect(
      metricPricer(
        tokens,
        {},
      )({ chain: 'stellar', asset: 'XLM', issuer: null }),
    ).toBeNull();
  });

  it('values a dollar token at exactly 1, by its contract', () => {
    expect(
      pricer({
        chain: 'solana',
        asset: 'USDC',
        issuer: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      }),
    ).toBe(1);
    // A token that is not a dollar is not valued from the live list either.
    expect(
      pricer({
        chain: 'solana',
        asset: 'WIF',
        issuer: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
      }),
    ).toBeNull();
  });

  it('keys Stellar dollars by code AND issuer', () => {
    expect(
      pricer({ chain: 'stellar', asset: 'USDC', issuer: USDC_ISSUER }),
    ).toBe(1);
    expect(
      pricer({ chain: 'stellar', asset: 'USDT0', issuer: USDT0_ISSUER }),
    ).toBe(1);
    // Anyone can issue a USDC: another issuer is not Circle's.
    expect(
      pricer({ chain: 'stellar', asset: 'USDC', issuer: FAKE_ISSUER }),
    ).toBeNull();
    // Circle's issuer with another code is not USDC either.
    expect(
      pricer({ chain: 'stellar', asset: 'EURC', issuer: USDC_ISSUER }),
    ).toBeNull();
  });

  it('adds the Stellar dollars only when the list does not have them', () => {
    const withDollars = metricTokens(tokens, {});
    expect(
      withDollars.filter(
        (t) => t.blockchain === 'stellar' && t.contractAddress,
      ),
    ).toHaveLength(2);
  });

  it('sums the priced amounts and counts the rest as unpriced', () => {
    const { usd, unpriced } = valueAmounts(
      [
        {
          chain: 'stellar',
          asset: 'XLM',
          issuer: null,
          amount: '10',
          count: 2,
        },
        {
          chain: 'stellar',
          asset: 'USDC',
          issuer: USDC_ISSUER,
          amount: '5.5',
          count: 1,
        },
        {
          chain: 'stellar',
          asset: 'USDC',
          issuer: FAKE_ISSUER,
          amount: '1000',
          count: 4,
        },
      ],
      pricer,
    );
    expect(usd).toBeCloseTo(8.5, 10);
    expect(unpriced).toBe(4);
  });

  it('labels a mainnet asset no price covers as other, so a look-alike never names USDC', () => {
    expect(
      assetLabel(
        { chain: 'stellar', asset: 'USDC', issuer: FAKE_ISSUER },
        'public',
        pricer,
      ),
    ).toBe('other');
    expect(
      assetLabel(
        { chain: 'stellar', asset: 'USDC', issuer: USDC_ISSUER },
        'public',
        pricer,
      ),
    ).toBe('USDC');
    expect(
      assetLabel(
        { chain: 'stellar', asset: 'USDC', issuer: FAKE_ISSUER },
        'testnet',
        pricer,
      ),
    ).toBe('USDC');
    expect(
      assetLabel(
        { chain: 'stellar', asset: 'bad code!', issuer: null },
        'testnet',
        pricer,
      ),
    ).toBe('other');
  });
});
