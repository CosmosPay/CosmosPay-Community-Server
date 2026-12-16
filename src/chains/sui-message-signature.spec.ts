import { verifySuiMessage } from '@/chains/sui-message-signature';

// Made with @mysten/sui's signPersonalMessage for the secret key 0x0102…20.
const MESSAGE = Buffer.from(
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z',
);
const ED25519 = {
  address: '0x7573c697fa68450f04fa0dee2d39dcdc8a5ccf5db547f3e47638a6f8eeeec110',
  signature:
    'AG2bdecoOm7VtQTg2UViJ8JcY54q3LsdEitWy1CWy3iYEBQtGKaQm/eO8wzezecTtFuheeRYTmDw3iHRuUGUsAd5tVYuj+ZU+UB4sRLoqYunkB+FOuaVvtfg45ELrQSWZA==',
};
const SECP256K1 = {
  address: '0x888ccd887822e692bceebbd29743917e77932d72c7bd5da6a2a502ddef4f5837',
  signature:
    'AbwlnntbgQe0I6cwd8xPKlw2fMNSxD2op1QUxmzBEgdkG+5Xw4wGnqOSAdgmwx22THx20yyO24JPpAi6rlAAa3IChL91YiYrvWlACFdI875q+lKuMXFVGB7OMbZjUcz/pLA=',
};

describe('verifySuiMessage (personal message)', () => {
  it.each([
    ['Ed25519', ED25519],
    ['secp256k1', SECP256K1],
  ])('verifies a %s signature', (_, { address, signature }) => {
    expect(verifySuiMessage(address, MESSAGE, signature)).toBe(true);
  });

  it('refuses another message, another address and junk', () => {
    expect(
      verifySuiMessage(
        ED25519.address,
        Buffer.from('other'),
        ED25519.signature,
      ),
    ).toBe(false);
    expect(
      verifySuiMessage(SECP256K1.address, MESSAGE, ED25519.signature),
    ).toBe(false);
    expect(verifySuiMessage(ED25519.address, MESSAGE, 'AAAA')).toBe(false);
  });
});
