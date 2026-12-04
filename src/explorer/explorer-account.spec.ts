import {
  assetCode,
  emptyAccount,
  latestActivity,
  walletsOf,
  type ExplorerActivity,
} from '@/explorer/explorer-account';

const G = 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO';
const SOL = '7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs';

const event = (id: string, createdAt: string): ExplorerActivity => ({
  id,
  product: 'pay',
  kind: 'payment_link',
  network: 'stellar',
  txHash: null,
  amount: null,
  asset: null,
  status: 'pending',
  createdAt,
});

describe('walletsOf', () => {
  it('lists the sign-up address first, then each backup, in the response shape', () => {
    expect(
      walletsOf({ chain: 'stellar', address: G }, [
        { chain: 'solana', address: SOL },
      ]),
    ).toEqual([
      {
        chain: 'stellar',
        network: 'stellar',
        address: G,
        label: null,
        source: 'cosmos-wallet',
      },
      {
        chain: 'solana',
        network: 'solana',
        address: SOL,
        label: null,
        source: 'cosmos-wallet',
      },
    ]);
  });

  it('keeps one wallet per network and address', () => {
    const wallets = walletsOf({ chain: 'stellar', address: G }, [
      { chain: 'stellar', address: G },
      { chain: 'stellar', address: G },
    ]);
    expect(wallets).toHaveLength(1);
  });

  /* EIP-55 is a checksum, not an identity: one EVM account in two spellings. */
  it('compares EVM addresses without letter case, on the same network only', () => {
    const mixed = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
    const wallets = walletsOf({ chain: 'monad', address: mixed }, [
      { chain: 'monad', address: mixed.toLowerCase() },
      { chain: 'arc', address: mixed.toLowerCase() },
    ]);
    expect(wallets.map((w) => [w.network, w.address])).toEqual([
      ['monad', mixed],
      ['arc', mixed.toLowerCase()],
    ]);
  });

  /* base58 is case-sensitive: two spellings are two accounts. */
  it('never folds the case of a Solana address', () => {
    const other = SOL.toLowerCase();
    expect(
      walletsOf({ chain: 'solana', address: SOL }, [
        { chain: 'solana', address: other },
      ]),
    ).toHaveLength(2);
  });

  it('names an unknown chain with a null network rather than guessing', () => {
    expect(walletsOf({ chain: 'tron', address: 'T123' }, [])).toEqual([
      expect.objectContaining({ chain: 'tron', network: null }),
    ]);
  });

  it('skips an empty address', () => {
    expect(walletsOf({ chain: 'stellar', address: '' }, [])).toEqual([]);
  });
});

describe('latestActivity', () => {
  it('orders newest first across lists, breaking a tie by id, and cuts at the limit', () => {
    const same = '2026-12-01T00:00:00.000Z';
    const result = latestActivity(
      [
        [event('a', '2026-11-01T00:00:00.000Z'), event('c', same)],
        [event('b', same), event('d', '2026-12-02T00:00:00.000Z')],
      ],
      3,
    );
    expect(result.map((e) => e.id)).toEqual(['d', 'c', 'b']);
  });

  it('answers an empty list for no sources', () => {
    expect(latestActivity([], 50)).toEqual([]);
    expect(emptyAccount()).toEqual({ wallets: [], activity: [] });
  });
});

describe('assetCode', () => {
  it.each([
    ['native', 'stellar', 'XLM'],
    ['native', 'solana', 'SOL'],
    ['native', 'monad', 'MON'],
    ['native', 'eth', null],
    ['USDC', 'stellar', 'USDC'],
    ['USDT0', 'stellar', 'USDT0'],
    ['0x534b2f3A21130d7a60830c2Df862319e593943A3', 'monad', null],
    ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'solana', null],
    [null, 'stellar', null],
  ])('reads %s on %s as %s', (asset, chain, code) => {
    expect(assetCode(asset, chain)).toBe(code);
  });
});
