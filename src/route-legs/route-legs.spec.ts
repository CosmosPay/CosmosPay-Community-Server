import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import {
  anchorKindRefusal,
  crossChainAnchorRefusal,
  decimalAtMost,
  deliveryRefusal,
  relayLegAsset,
  siblingRefusal,
  STELLAR_USDT0,
  swapAnchorRefusal,
  type CrossChainAnchor,
  type RouteLegRequest,
  type SwapAnchor,
} from '@/route-legs/route-legs';
import { ROUTE_LEG_WINDOW_MS } from '@/route-legs/route-legs.constants';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const ACCOUNT = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const OTHER = 'GCKFBEIYV2U22IO2BJ4KVJOIP7XPWQGQFKKWXR6DOSJBV7STMAQSMTGG';
const DEPOSIT = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const USDC = { code: USDC_ASSET_CODE, issuer: USDC_ISSUER };

function swap(over: Partial<SwapAnchor> = {}): SwapAnchor {
  return {
    status: 'SUCCEEDED',
    destination: ACCOUNT,
    destAsset: USDC_ASSET_CODE,
    destAssetIssuer: USDC_ISSUER,
    destEstimated: '25.1234567',
    feeAmount: '0.25',
    createdAt: new Date(NOW.getTime() - 60_000),
    ...over,
  };
}

function bridge(over: Partial<RouteLegRequest> = {}): RouteLegRequest {
  return {
    kind: 'cctp',
    source: ACCOUNT,
    asset: USDC,
    amount: '25.1234567',
    ...over,
  };
}

function crossChain(over: Partial<CrossChainAnchor> = {}): CrossChainAnchor {
  return {
    status: 'AWAITING_DEPOSIT',
    originChain: 'arb',
    depositAddress: DEPOSIT,
    depositMemo: null,
    amountIn: '10.123456',
    feeAmount: '0.050617',
    expiresAt: new Date(NOW.getTime() + 20 * 60_000),
    createdAt: new Date(NOW.getTime() - 60_000),
    ...over,
  };
}

const usdt0Bridge = (over: Partial<RouteLegRequest> = {}): RouteLegRequest => ({
  kind: 'usdt0',
  source: ACCOUNT,
  asset: STELLAR_USDT0,
  amount: '10.1234567',
  delivery: { chain: 'arb', recipient: DEPOSIT.toLowerCase() },
  ...over,
});

describe('anchorKindRefusal', () => {
  it('lets each leg continue only the legs that can pay for it', () => {
    expect(anchorKindRefusal('cctp', 'swap')).toBeNull();
    expect(anchorKindRefusal('usdt0', 'swap')).toBeNull();
    expect(anchorKindRefusal('usdt0', 'cross-chain-swap')).toBeNull();
    expect(anchorKindRefusal('cross-chain-swap', 'swap')).toBeNull();
    expect(anchorKindRefusal('cctp', 'cross-chain-swap')).toMatch(/"swap"/);
    expect(anchorKindRefusal('cross-chain-swap', 'cross-chain-swap')).toMatch(
      /not a leg this one continues/,
    );
  });
});

describe('decimalAtMost', () => {
  it('compares decimals of different precision exactly', () => {
    expect(decimalAtMost('10.123456', '10.1234560')).toBe(true);
    expect(decimalAtMost('10.1234561', '10.123456')).toBe(false);
    expect(decimalAtMost('9', '10.0000001')).toBe(true);
    expect(decimalAtMost('not a number', '10')).toBe(false);
  });
});

describe('swapAnchorRefusal', () => {
  it('clears a finished, paid swap into the asset, credited to the source, for at least the amount', () => {
    expect(swapAnchorRefusal(swap(), bridge(), NOW)).toBeNull();
    expect(swapAnchorRefusal(swap(), bridge({ amount: '20' }), NOW)).toBeNull();
  });

  it('refuses a swap that has not succeeded', () => {
    for (const status of [
      'PENDING',
      'SUBMITTED',
      'FAILED',
      'EXPIRED',
    ] as const) {
      expect(swapAnchorRefusal(swap({ status }), bridge(), NOW)).toMatch(
        /not succeeded/,
      );
    }
  });

  it('refuses a swap past the window', () => {
    const old = new Date(NOW.getTime() - ROUTE_LEG_WINDOW_MS - 1);
    expect(swapAnchorRefusal(swap({ createdAt: old }), bridge(), NOW)).toMatch(
      /too old/,
    );
  });

  it('refuses a swap that charged no commission', () => {
    expect(swapAnchorRefusal(swap({ feeAmount: '0' }), bridge(), NOW)).toMatch(
      /charged no commission/,
    );
  });

  it('refuses a swap into another asset or issuer', () => {
    expect(
      swapAnchorRefusal(swap({ destAsset: 'XLM' }), bridge(), NOW),
    ).toMatch(/did not buy USDC/);
    expect(
      swapAnchorRefusal(swap({ destAssetIssuer: OTHER }), bridge(), NOW),
    ).toMatch(/did not buy USDC/);
  });

  it('refuses a swap that credited another account than the source', () => {
    expect(
      swapAnchorRefusal(swap({ destination: OTHER }), bridge(), NOW),
    ).toMatch(/another account/);
  });

  it('refuses a leg that sends more than the swap delivered', () => {
    expect(
      swapAnchorRefusal(swap(), bridge({ amount: '25.1234568' }), NOW),
    ).toMatch(/sends more/);
  });

  it('checks no account for a cross-chain swap, which has no source', () => {
    expect(
      swapAnchorRefusal(
        swap({
          destination: OTHER,
          destAsset: 'USDT0',
          destAssetIssuer: STELLAR_USDT0.issuer,
        }),
        {
          kind: 'cross-chain-swap',
          source: null,
          asset: STELLAR_USDT0,
          amount: '10',
        },
        NOW,
      ),
    ).toBeNull();
  });
});

describe('crossChainAnchorRefusal', () => {
  it('clears the bridge paying exactly the deposit address of a fresh, paid swap', () => {
    expect(
      crossChainAnchorRefusal(crossChain(), usdt0Bridge(), NOW),
    ).toBeNull();
  });

  it('refuses a swap that no longer takes a deposit', () => {
    expect(
      crossChainAnchorRefusal(
        crossChain({ status: 'PROCESSING' }),
        usdt0Bridge(),
        NOW,
      ),
    ).toMatch(/no longer takes a deposit/);
    expect(
      crossChainAnchorRefusal(
        crossChain({ expiresAt: NOW }),
        usdt0Bridge(),
        NOW,
      ),
    ).toMatch(/no longer takes a deposit/);
  });

  it('refuses a swap past the window or that charged no commission', () => {
    const old = new Date(NOW.getTime() - ROUTE_LEG_WINDOW_MS - 1);
    expect(
      crossChainAnchorRefusal(
        crossChain({ createdAt: old }),
        usdt0Bridge(),
        NOW,
      ),
    ).toMatch(/too old/);
    expect(
      crossChainAnchorRefusal(
        crossChain({ feeAmount: '0' }),
        usdt0Bridge(),
        NOW,
      ),
    ).toMatch(/charged no commission/);
  });

  it('refuses a bridge that pays another address, network or a memo deposit', () => {
    const elsewhere = (delivery: RouteLegRequest['delivery']) =>
      crossChainAnchorRefusal(crossChain(), usdt0Bridge({ delivery }), NOW);
    expect(elsewhere({ chain: 'op', recipient: DEPOSIT })).toMatch(
      /deposit address/,
    );
    expect(
      elsewhere({ chain: 'arb', recipient: '0x' + '11'.repeat(20) }),
    ).toMatch(/deposit address/);
    expect(elsewhere(undefined)).toMatch(/deposit address/);
    expect(
      crossChainAnchorRefusal(
        crossChain({ depositMemo: '7' }),
        usdt0Bridge(),
        NOW,
      ),
    ).toMatch(/deposit address/);
  });
});

describe('deliveryRefusal', () => {
  it('lets the bridge deliver at most what the swap takes', () => {
    expect(deliveryRefusal('10.123456', { amountIn: '10.123456' })).toBeNull();
    expect(deliveryRefusal('10.1234561', { amountIn: '10.123456' })).toMatch(
      /delivers more/,
    );
  });
});

describe('relayLegAsset', () => {
  it('is USDT0 on Stellar for what the bridge delivers on one of its networks', () => {
    expect(relayLegAsset('arb', 'USDT0')).toEqual(STELLAR_USDT0);
    expect(relayLegAsset('op', 'usdt0')).toEqual(STELLAR_USDT0);
    expect(relayLegAsset('eth', 'USDT')).toEqual(STELLAR_USDT0);
  });

  it('is nothing for another asset, the legacy USDT or a network the bridge does not reach', () => {
    expect(relayLegAsset('arb', 'USDC')).toBeNull();
    expect(relayLegAsset('op', 'USDT')).toBeNull();
    expect(relayLegAsset('eth', 'USDT0')).toBeNull();
    expect(relayLegAsset('stellar', 'USDT0')).toBeNull();
    expect(relayLegAsset('btc', 'BTC')).toBeNull();
  });
});

describe('siblingRefusal', () => {
  const lastLeg = {
    legKind: 'cross-chain-swap',
    legRef: DEPOSIT.toLowerCase(),
  };
  const bridge = { legKind: 'usdt0', legRef: 'hash_1' };

  it('lets the first leg after a swap through, whichever it is', () => {
    expect(siblingRefusal('usdt0', DEPOSIT, [])).toBeNull();
    expect(siblingRefusal('cross-chain-swap', null, [])).toBeNull();
    expect(siblingRefusal('cctp', null, [])).toBeNull();
  });

  it('binds the bridge to the deposit of the cross-chain leg opened before it', () => {
    expect(siblingRefusal('usdt0', DEPOSIT, [lastLeg])).toBeNull();
    expect(
      siblingRefusal('usdt0', DEPOSIT.toUpperCase().replace('0X', '0x'), [
        lastLeg,
      ]),
    ).toBeNull();
    expect(
      siblingRefusal('usdt0', '0x0000000000000000000000000000000000000001', [
        lastLeg,
      ]),
    ).toMatch(/must pay its deposit address/);
    expect(siblingRefusal('usdt0', null, [lastLeg])).toMatch(
      /must pay its deposit address/,
    );
  });

  it('refuses a cross-chain leg opened after the bridge: it cannot be what the bridge paid', () => {
    expect(siblingRefusal('cross-chain-swap', null, [bridge])).toMatch(
      /pays its own commission/,
    );
  });
});
