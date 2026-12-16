import { secp256k1 } from '@noble/curves/secp256k1.js';
import {
  cashaddrP2pkh,
  utxoAddressesOf,
  verifyUtxoMessage,
} from '@/chains/utxo-message-signature';

// Vectors made with bitcoinjs-message (and checked by its `verify`) for the
// secret key 1, whose addresses on each coin are public.
const MESSAGE = Buffer.from(
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z',
);
const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const KEY_ONE = Buffer.from(
  '0000000000000000000000000000000000000000000000000000000000000001',
  'hex',
);
const SIGNED = {
  btc: {
    address: '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH',
    signature:
      'H7oAbAQlAiAa+5I+3qKz9gnn1hajCbRjDt8m6TpkusJjWDkruSE1Pr+/4pnMw3wxQdMMwY2+OuC9Uy/tGiXu1do=',
  },
  ltc: {
    address: 'LVuDpNCSSj6pQ7t9Pv6d6sUkLKoqDEVUnJ',
    signature:
      'H6WERDrvVnl5ZXXc3AZowX/yEFIIBJa2Jd5YOgJGLMdfKP+7x88MX+2Z80xY7ZGCisZy8Zu5jTTUc0WvI4cTJ7I=',
  },
  doge: {
    address: 'DFpN6QqFfUm3gKNaxN6tNcab1FArL9cZLE',
    signature:
      'IPB7yLkbSeHVjR4UE+txNhS43d1RPS4w5U9Tb75+Ikb/eckial/6pEdiajI41SuipBfbaHS9GNgqp+5hR5jgW7k=',
  },
  dash: {
    address: 'XmN7PQYWKn5MJFna5fRYgP6mxT2F7xpekE',
    signature:
      'INnZtRec1b4fnRaq8cZB9OF9ExMUJNJD94uCXfI8d0jiO2WmpQ64zemHrRmBWZfYDIzwgcLlUkXh4vNSYIh3cro=',
  },
  zec: {
    address: 't1UYsZVJkLPeMjxEtACvSxfWuNmddpWfxzs',
    signature:
      'HzyGAeccgZjt55o1Vdu393cl8SmArglXKrAFCy6QMtlSOSdtJEwvkMq64WFvF0DTgRN1ljvnsIuC+FkUWH/FInw=',
  },
} as const;

describe('verifyUtxoMessage (BIP-137)', () => {
  it.each(Object.entries(SIGNED))(
    'verifies a %s signature made by the coin’s own client format',
    (coin, { address, signature }) => {
      expect(
        verifyUtxoMessage(
          coin as keyof typeof SIGNED,
          address,
          MESSAGE,
          signature,
        ),
      ).toBe(true);
    },
  );

  it('verifies the same key’s SegWit addresses, whatever header the wallet wrote', () => {
    const segwitHeader =
      'J7oAbAQlAiAa+5I+3qKz9gnn1hajCbRjDt8m6TpkusJjWDkruSE1Pr+/4pnMw3wxQdMMwY2+OuC9Uy/tGiXu1do=';
    for (const signature of [segwitHeader, SIGNED.btc.signature]) {
      expect(
        verifyUtxoMessage(
          'btc',
          'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          MESSAGE,
          signature,
        ),
      ).toBe(true);
      expect(
        verifyUtxoMessage(
          'btc',
          '3JvL6Ymt8MVWiCNHC7oWU6nLeHNJKLZGLN',
          MESSAGE,
          signature,
        ),
      ).toBe(true);
    }
  });

  it('verifies an uncompressed key’s legacy address, and no SegWit one', () => {
    const signature =
      'G7oAbAQlAiAa+5I+3qKz9gnn1hajCbRjDt8m6TpkusJjWDkruSE1Pr+/4pnMw3wxQdMMwY2+OuC9Uy/tGiXu1do=';
    expect(
      verifyUtxoMessage(
        'btc',
        '1EHNa6Q4Jz2uvNExL497mE43ikXhwF6kZm',
        MESSAGE,
        signature,
      ),
    ).toBe(true);
    expect(
      utxoAddressesOf('btc', secp256k1.getPublicKey(KEY_ONE, false)),
    ).toEqual(['1EHNa6Q4Jz2uvNExL497mE43ikXhwF6kZm']);
  });

  it('verifies Bitcoin Cash with Bitcoin’s magic, against the cashaddr, with or without its prefix', () => {
    const cash = 'bitcoincash:qp63uahgrxged4z5jswyt5dn5v3lzsem6cy4spdc2h';
    expect(verifyUtxoMessage('bch', cash, MESSAGE, SIGNED.btc.signature)).toBe(
      true,
    );
    expect(
      verifyUtxoMessage('bch', cash.slice(12), MESSAGE, SIGNED.btc.signature),
    ).toBe(true);
  });

  it('builds cashaddr as the Bitcoin Cash spec does', () => {
    // The spec's pair: 1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu is this key hash.
    const keyHash = Buffer.from(
      '76a04053bda0a88bda5177b86a15c3b29f559873',
      'hex',
    );
    expect(cashaddrP2pkh('bitcoincash', keyHash)).toBe(
      'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a',
    );
  });

  it('refuses another message, another coin’s magic, another address and junk', () => {
    const { address, signature } = SIGNED.ltc;
    expect(
      verifyUtxoMessage('ltc', address, Buffer.from('other'), signature),
    ).toBe(false);
    expect(
      verifyUtxoMessage('doge', SIGNED.doge.address, MESSAGE, signature),
    ).toBe(false);
    expect(
      verifyUtxoMessage(
        'btc',
        SIGNED.btc.address,
        MESSAGE,
        SIGNED.ltc.signature,
      ),
    ).toBe(false);
    expect(
      verifyUtxoMessage('btc', SIGNED.btc.address, MESSAGE, 'not base64!'),
    ).toBe(false);
    expect(verifyUtxoMessage('btc', SIGNED.btc.address, MESSAGE, '')).toBe(
      false,
    );
  });

  it('refuses a high-s twin of a valid signature', () => {
    const raw = Buffer.from(SIGNED.btc.signature, 'base64');
    const s = BigInt(`0x${raw.subarray(33).toString('hex')}`);
    const highS = (SECP256K1_N - s).toString(16).padStart(64, '0');
    const twin = Buffer.concat([
      Buffer.from([raw[0] ^ 1]),
      raw.subarray(1, 33),
      Buffer.from(highS, 'hex'),
    ]).toString('base64');
    expect(verifyUtxoMessage('btc', SIGNED.btc.address, MESSAGE, twin)).toBe(
      false,
    );
  });
});
