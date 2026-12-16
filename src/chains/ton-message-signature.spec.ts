import {
  tonAccountHash,
  tonWalletHash,
  TON_WALLETS,
  verifyTonMessage,
} from '@/chains/ton-message-signature';

// Addresses computed by @ton/ton (WalletContractV4 / WalletContractV5R1 on the
// basechain) for the key of the secret 0x0102…20.
const MESSAGE = Buffer.from(
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z',
);
const KEY = '79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664';
const SIGNATURE = `${KEY}:3be2b4fbce56738305f4481f92c54344ecfd994bfc35653176df5458cb5aae34c6058398056548ba93a5c03982e9f6a7d5cbd5e27097f688f7ccc756640e1104`;
const V4 = {
  raw: '0:e71f2b5f35e5cd52f7dd471e359e5b15a93fc3b88fd6bc5cccacd9d5afb9fc85',
  friendly: 'EQDnHytfNeXNUvfdRx41nlsVqT_DuI_WvFzMrNnVr7n8hWAO',
};
const V5 = {
  raw: '0:2bfb4096c377e5289c06fa4a388baed95421c97600ea11a60a608a14215485b5',
  friendly: 'UQAr-0CWw3flKJwG-ko4i67ZVCHJdgDqEaYKYIoUIVSFtYhX',
};

describe('TON wallet addresses', () => {
  it('rebuilds the addresses TON’s SDK computes for wallet v4r2 and v5r1', () => {
    const key = Buffer.from(KEY, 'hex');
    expect(
      Buffer.from(tonWalletHash(TON_WALLETS.v4r2, key)).toString('hex'),
    ).toBe(V4.raw.slice(2));
    expect(
      Buffer.from(tonWalletHash(TON_WALLETS.v5r1, key)).toString('hex'),
    ).toBe(V5.raw.slice(2));
  });

  it('reads raw and user-friendly addresses, and refuses a bad checksum', () => {
    expect(Buffer.from(tonAccountHash(V4.friendly)!).toString('hex')).toBe(
      V4.raw.slice(2),
    );
    expect(Buffer.from(tonAccountHash(V5.friendly)!).toString('hex')).toBe(
      V5.raw.slice(2),
    );
    expect(tonAccountHash(`${V4.friendly.slice(0, -1)}A`)).toBeNull();
    expect(tonAccountHash(`-1:${V4.raw.slice(2)}`)).toBeNull();
  });
});

describe('verifyTonMessage', () => {
  it.each([V4.raw, V4.friendly, V5.raw, V5.friendly])(
    'verifies the key’s wallet %s',
    (address) => {
      expect(verifyTonMessage(address, MESSAGE, SIGNATURE)).toBe(true);
    },
  );

  it('refuses another wallet, another message and junk', () => {
    expect(verifyTonMessage(`0:${'00'.repeat(32)}`, MESSAGE, SIGNATURE)).toBe(
      false,
    );
    expect(verifyTonMessage(V5.friendly, Buffer.from('other'), SIGNATURE)).toBe(
      false,
    );
    expect(
      verifyTonMessage(V5.friendly, MESSAGE, SIGNATURE.split(':')[1]),
    ).toBe(false);
  });
});
