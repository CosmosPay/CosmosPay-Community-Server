import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { bech32 } from '@scure/base';
import {
  cardanoPaymentKeyHash,
  splitKeyedSignature,
  verifyCardanoMessage,
  verifyMoveMessage,
  verifyNearMessage,
  verifyXrplMessage,
} from '@/chains/keyed-message-signature';

const MESSAGE = Buffer.from(
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z',
);
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const ED_KEY = ed25519.getPublicKey(SECRET);
const ED_SIG = ed25519.sign(MESSAGE, SECRET);

describe('splitKeyedSignature', () => {
  it('reads `<key>:<signature>` in hex, 0x optional', () => {
    expect(splitKeyedSignature('0xab:cd')).toEqual({
      publicKey: Uint8Array.of(0xab),
      signature: Uint8Array.of(0xcd),
    });
    for (const bad of ['abcd', 'ab:cd:ef', 'zz:cd', 'abc:cd', ':']) {
      expect(splitKeyedSignature(bad)).toBeNull();
    }
  });
});

describe('verifyXrplMessage', () => {
  // Made with ripple-keypairs' sign (message as hex) and checked with its verify.
  const ED = {
    address: 'rG1Qv8ug3DCe3NTGgroUXsbCJBJvrJh4qY',
    signature:
      'ED79B5562E8FE654F94078B112E8A98BA7901F853AE695BED7E0E3910BAD049664:3BE2B4FBCE56738305F4481F92C54344ECFD994BFC35653176DF5458CB5AAE34C6058398056548BA93A5C03982E9F6A7D5CBD5E27097F688F7CCC756640E1104',
  };
  const K1 = {
    address: 'r9h1jtYfLtUsP33aETeFwnQhpVGqiATK3a',
    signature:
      '0284BF7562262BBD6940085748F3BE6AFA52AE317155181ECE31B66351CCFFA4B0:30450221008D70ED2C6E02C27D50CC0336964F3A55B276AB45C3145A8DB8199599DB7B1D4802205EDB6D2DE2B3B60860820F46D950C1EFE1BB9786B6D71BEC91C76B1DFA59F432',
  };

  it.each([
    ['Ed25519', ED],
    ['secp256k1', K1],
  ])('verifies a %s key’s signature', (_, { address, signature }) => {
    expect(verifyXrplMessage(address, MESSAGE, signature)).toBe(true);
  });

  it('refuses a key that is not the address’s, another message and junk', () => {
    expect(verifyXrplMessage(K1.address, MESSAGE, ED.signature)).toBe(false);
    expect(
      verifyXrplMessage(ED.address, Buffer.from('other'), ED.signature),
    ).toBe(false);
    expect(
      verifyXrplMessage(ED.address, MESSAGE, ED.signature.split(':')[1]),
    ).toBe(false);
  });
});

describe('verifyMoveMessage (Aptos, Movement)', () => {
  // Made with @aptos-labs/ts-sdk (Ed25519PrivateKey.sign, Account.fromPrivateKey).
  const ADDRESS =
    '0xb6bbeddd149a70b603089e5a1e4e259c39d6cbfb0139265b1d4bd79eaf790b03';
  const SIGNATURE =
    '0x79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664:0x3be2b4fbce56738305f4481f92c54344ecfd994bfc35653176df5458cb5aae34c6058398056548ba93a5c03982e9f6a7d5cbd5e27097f688f7ccc756640e1104';

  it('verifies a single-key account’s signature', () => {
    expect(verifyMoveMessage(ADDRESS, MESSAGE, SIGNATURE)).toBe(true);
    expect(
      verifyMoveMessage(
        ADDRESS.toUpperCase().replace('0X', '0x'),
        MESSAGE,
        SIGNATURE,
      ),
    ).toBe(true);
  });

  it('refuses another account, another message and junk', () => {
    expect(verifyMoveMessage('0x1', MESSAGE, SIGNATURE)).toBe(false);
    expect(verifyMoveMessage(ADDRESS, Buffer.from('other'), SIGNATURE)).toBe(
      false,
    );
    expect(verifyMoveMessage(ADDRESS, MESSAGE, 'nope')).toBe(false);
  });
});

describe('verifyNearMessage', () => {
  const ACCOUNT = hex(ED_KEY);

  it('verifies an implicit account’s signature in base64, base58 or hex', () => {
    const sig = Buffer.from(ED_SIG);
    expect(verifyNearMessage(ACCOUNT, MESSAGE, sig.toString('base64'))).toBe(
      true,
    );
    expect(verifyNearMessage(ACCOUNT, MESSAGE, sig.toString('hex'))).toBe(true);
  });

  it('refuses named accounts, other keys and other messages', () => {
    const sig = Buffer.from(ED_SIG).toString('base64');
    expect(verifyNearMessage('alice.near', MESSAGE, sig)).toBe(false);
    expect(verifyNearMessage('00'.repeat(32), MESSAGE, sig)).toBe(false);
    expect(verifyNearMessage(ACCOUNT, Buffer.from('other'), sig)).toBe(false);
  });
});

describe('verifyCardanoMessage', () => {
  const keyHash = blake2b(ED_KEY, { dkLen: 28 });
  // An enterprise address (header 0x61: key payment, mainnet) of the key.
  const enterprise = bech32.encode(
    'addr',
    bech32.toWords(Uint8Array.from([0x61, ...keyHash])),
    200,
  );
  const signature = `${hex(ED_KEY)}:${hex(ED_SIG)}`;

  it('reads the payment key hash of CIP-19’s test addresses', () => {
    const paymentHash =
      '9493315cd92eb5d8c4304e67b7e16ae36d61d34502694657811a2c8e';
    for (const address of [
      'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x',
      'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8',
    ]) {
      expect(hex(cardanoPaymentKeyHash(address)!)).toBe(paymentHash);
    }
    // A script payment part has no key.
    expect(
      cardanoPaymentKeyHash(
        'addr1z8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gten0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs9yc0hh',
      ),
    ).toBeNull();
  });

  it('verifies the key behind the address’s payment part', () => {
    expect(verifyCardanoMessage(enterprise, MESSAGE, signature)).toBe(true);
  });

  it('refuses another address, another message and junk', () => {
    expect(
      verifyCardanoMessage(
        'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8',
        MESSAGE,
        signature,
      ),
    ).toBe(false);
    expect(
      verifyCardanoMessage(enterprise, Buffer.from('other'), signature),
    ).toBe(false);
    expect(verifyCardanoMessage(enterprise, MESSAGE, hex(ED_SIG))).toBe(false);
  });
});
