import { USDC_ISSUER } from '@/cctp/cctp.constants';
import {
  canonicalFlowAsset,
  flowAsset,
  memberDayPoints,
  transfersOf,
  type HorizonOperation,
  type MemberDayContext,
} from '@/platform-metrics/stellar-flows/stellar-flows';
import { USDT0_ISSUER } from '@/usdt0/usdt0.constants';

const A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const OUTSIDER = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const FAKE_ISSUER = 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';

let seq = 1;
function op(fields: Partial<HorizonOperation>): HorizonOperation {
  const id = String(260_000_000_000_000_000n + BigInt(seq++));
  return {
    id,
    paging_token: id,
    type: 'payment',
    created_at: '2026-04-01T12:00:00Z',
    transaction_successful: true,
    ...fields,
  };
}

const usdcPayment = (from: string, to: string, amount: string) =>
  op({
    type: 'payment',
    from,
    to,
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    amount,
  });

function context(
  member: string,
  over: Partial<MemberDayContext> = {},
): MemberDayContext {
  return {
    member,
    day: '2026-04-01',
    inSet: (address) => address === A || address === B,
    scannedPast: () => false,
    xlmPrice: 0.5,
    ...over,
  };
}

const value = (
  points: ReturnType<typeof memberDayPoints>,
  metric: string,
  dimension = '',
) =>
  points.find((p) => p.metric === metric && p.dimension === dimension)?.value;

describe('Stellar wallet flows', () => {
  it('keys a dollar by code AND issuer', () => {
    expect(flowAsset('credit_alphanum4', 'USDC', USDC_ISSUER)).toBe('USDC');
    expect(flowAsset('credit_alphanum12', 'USDT0', USDT0_ISSUER)).toBe('USDT0');
    expect(flowAsset('credit_alphanum4', 'USDC', FAKE_ISSUER)).toBeNull();
    expect(flowAsset('native', undefined, undefined)).toBe('XLM');
    expect(canonicalFlowAsset(`USDC:${USDC_ISSUER}`)).toBe('USDC');
    expect(canonicalFlowAsset(`USDC:${FAKE_ISSUER}`)).toBeNull();
    expect(canonicalFlowAsset('native')).toBe('XLM');
  });

  it('reads the transfers of every counted operation type', () => {
    expect(
      transfersOf(
        op({
          type: 'path_payment_strict_send',
          from: A,
          to: B,
          source_asset_type: 'native',
          source_amount: '100',
          asset_type: 'credit_alphanum4',
          asset_code: 'USDC',
          asset_issuer: USDC_ISSUER,
          amount: '40',
        }),
      ),
    ).toEqual([{ from: A, to: B, asset: 'XLM', amount: '100' }]);
    expect(
      transfersOf(
        op({
          type: 'create_account',
          funder: A,
          account: B,
          starting_balance: '2',
        }),
      ),
    ).toEqual([{ from: A, to: B, asset: 'XLM', amount: '2' }]);
    expect(
      transfersOf(
        op({
          type: 'create_claimable_balance',
          source_account: A,
          asset: `USDC:${USDC_ISSUER}`,
          amount: '5',
          claimants: [{ destination: A }, { destination: B }],
        }),
      ),
    ).toEqual([{ from: A, to: B, asset: 'USDC', amount: '5' }]);
    expect(
      transfersOf(
        op({
          type: 'liquidity_pool_deposit',
          source_account: A,
          liquidity_pool_id: 'pool',
          reserves_deposited: [
            { asset: 'native', amount: '10' },
            { asset: `USDC:${USDC_ISSUER}`, amount: '4' },
          ],
        }),
      ),
    ).toHaveLength(2);
    expect(
      transfersOf(
        op({
          type: 'invoke_host_function',
          asset_balance_changes: [
            {
              asset_type: 'credit_alphanum12',
              asset_code: 'USDT0',
              asset_issuer: USDT0_ISSUER,
              type: 'transfer',
              from: A,
              to: 'CCONTRACT',
              amount: '3',
            },
          ],
        }),
      ),
    ).toEqual([{ from: A, to: 'CCONTRACT', asset: 'USDT0', amount: '3' }]);
    expect(transfersOf(op({ type: 'change_trust' }))).toEqual([]);
  });

  it('values USDC at 1 and XLM at the day price, and marks the sender active', () => {
    const points = memberDayPoints(
      [
        usdcPayment(A, OUTSIDER, '25'),
        op({ from: A, to: OUTSIDER, asset_type: 'native', amount: '10' }),
      ],
      context(A),
    );
    expect(value(points, 'usd_moved')).toBe('30');
    expect(value(points, 'moved_amount', 'USDC')).toBe('25');
    expect(value(points, 'moved_amount', 'XLM')).toBe('10');
    expect(value(points, 'transfers')).toBe(2);
    expect(value(points, 'operations')).toBe(2);
    expect(value(points, 'active_wallets')).toBe(1);
  });

  it('ignores a look-alike USDC entirely', () => {
    const fake = op({
      from: OUTSIDER,
      to: A,
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: FAKE_ISSUER,
      amount: '1000000',
    });
    expect(memberDayPoints([fake], context(A))).toEqual([]);
  });

  it('ignores dust from outside the set, and amounts of 0, but not a wallet own small send', () => {
    const poison = usdcPayment(OUTSIDER, A, '0.0000001');
    const zero = op({
      from: A,
      to: OUTSIDER,
      asset_type: 'native',
      amount: '0',
    });
    expect(memberDayPoints([poison, zero], context(A))).toEqual([]);

    const ownTiny = usdcPayment(A, OUTSIDER, '0.0000001');
    const points = memberDayPoints([ownTiny], context(A));
    expect(value(points, 'transfers')).toBe(1);
    expect(value(points, 'active_wallets')).toBe(1);
  });

  it('counts a transfer between two wallets of the set once', () => {
    const between = usdcPayment(A, B, '50');
    const token = BigInt(between.paging_token);
    // A's scan reads it first: nobody counted it yet.
    const first = memberDayPoints([between], context(A));
    expect(value(first, 'usd_moved')).toBe('50');
    // B's scan reads it later: A's cursor is already past it.
    const second = memberDayPoints(
      [between],
      context(B, {
        scannedPast: (address, t) => address === A && t <= token,
      }),
    );
    expect(value(second, 'usd_moved')).toBeUndefined();
    // B still received a valued amount: active that day.
    expect(value(second, 'active_wallets')).toBe(1);
  });

  it('skips operations of failed transactions and transfers the wallet is not part of', () => {
    const failed = {
      ...usdcPayment(A, OUTSIDER, '9'),
      transaction_successful: false,
    };
    const others = op({
      type: 'invoke_host_function',
      asset_balance_changes: [
        {
          asset_type: 'native',
          type: 'transfer',
          from: OUTSIDER,
          to: B,
          amount: '9',
        },
      ],
    });
    expect(memberDayPoints([failed, others], context(A))).toEqual([]);
  });

  it('counts XLM on a day with no stored price as unpriced', () => {
    const points = memberDayPoints(
      [op({ from: A, to: OUTSIDER, asset_type: 'native', amount: '10' })],
      context(A, { xlmPrice: null }),
    );
    expect(value(points, 'usd_moved')).toBe('0');
    expect(value(points, 'unpriced')).toBe(1);
  });
});
