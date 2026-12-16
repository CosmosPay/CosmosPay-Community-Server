import { verifyTronMessage } from '@/chains/tron-message-signature';

// Made with TronWeb's trx.signMessageV2 for the secret key 0x0102…20.
const MESSAGE = Buffer.from(
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z',
);
const ADDRESS = 'TK31Bs4p7BZionueRbSrG5ZTfxPyHCLy3a';
const SIGNATURE =
  '0xc49c2d28164d3bdf672c91e1e9dc7e80a7bf18be3d2cb42e057da131176edf29125b1053863c32f33cffc1de2b83f2da7588c987e29e301d8cc06dff3add98171c';

describe('verifyTronMessage (TIP-191)', () => {
  it('verifies what TronWeb signs', () => {
    expect(verifyTronMessage(ADDRESS, MESSAGE, SIGNATURE)).toBe(true);
  });

  it('refuses another message, another address and junk', () => {
    expect(verifyTronMessage(ADDRESS, Buffer.from('other'), SIGNATURE)).toBe(
      false,
    );
    expect(
      verifyTronMessage(
        'TWer2Ygk5TEheHp3TPuYeqxmB6SsGZmaL6',
        MESSAGE,
        SIGNATURE,
      ),
    ).toBe(false);
    expect(verifyTronMessage(ADDRESS, MESSAGE, '0x1234')).toBe(false);
  });
});
