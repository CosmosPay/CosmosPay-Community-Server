import {
  starknetAccountAddress,
  starknetMessageHash,
  STARKNET_ACCOUNT_CLASSES,
  verifyStarknetMessage,
} from '@/chains/starknet-message-signature';

// Made with starknet.js: ec.starkCurve (getStarkKey, sign), hash.starknetKeccak
// and hash.calculateContractAddressFromHash, for the secret 0x0102…20.
const MESSAGE = Buffer.from(
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z',
);
const KEY = 0x39771d7ee49ada1867d1be72aa8da3bb61f29f09725bbe72c69369d2f1a7175n;
const R = '06e8026ebb6d0b46c5dc1b6962380f544fff9352617145371b3bfdb0625affe3';
const S = '053760418cc83fb21331396a44c22ecb6cbd7084b82eec8d872e37c390927516';
const SIGNATURE = `0x${KEY.toString(16).padStart(64, '0')}:${R}${S}`;
const OZ = '0x4472815ecfea85c8b6854ffdc872c345b75eaf946963e3e8a0aa3a9b51a2ba8';
const ARGENT =
  '0x12ec106529dd902eb58caca7d44f34f8f34b38cfe20c032b0e822c504f638e3';

describe('Starknet accounts', () => {
  it('hashes the message as starknet.js does', () => {
    expect(starknetMessageHash(MESSAGE)).toBe(
      0x13f43d3f68caef2087328d84ccbe58c14237ed4c506ac018c6fe8f05fd44be4n,
    );
  });

  it('rebuilds the OpenZeppelin and Argent account addresses of a key', () => {
    expect(
      starknetAccountAddress(STARKNET_ACCOUNT_CLASSES.openzeppelin, KEY),
    ).toBe(BigInt(OZ));
    expect(starknetAccountAddress(STARKNET_ACCOUNT_CLASSES.argent, KEY)).toBe(
      BigInt(ARGENT),
    );
  });
});

describe('verifyStarknetMessage', () => {
  it.each([OZ, ARGENT])('verifies the key’s account %s', (address) => {
    expect(verifyStarknetMessage(address, MESSAGE, SIGNATURE)).toBe(true);
  });

  it('refuses another account, another message and junk', () => {
    expect(verifyStarknetMessage('0x1234', MESSAGE, SIGNATURE)).toBe(false);
    expect(verifyStarknetMessage(OZ, Buffer.from('other'), SIGNATURE)).toBe(
      false,
    );
    expect(verifyStarknetMessage(OZ, MESSAGE, `${R}${S}`)).toBe(false);
  });
});
