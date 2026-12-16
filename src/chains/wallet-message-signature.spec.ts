import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { StrKey } from '@stellar/stellar-sdk';
import { encodeBase58 } from '@/chains/chain-address';
import { eip191Digest } from '@/chains/message-signature';
import { WALLET_CHAINS } from '@/chains/wallet-chains';
import { verifyWalletMessage } from '@/chains/wallet-message-signature';
import { CROSS_CHAIN_EVM_CHAIN_IDS } from '@/cross-chain-swaps/cross-chain-swaps.constants';

const MESSAGE =
  'Cosmos Pay Wallet sign-in\nchain: test\nemail: ana@example.com\nat: 2026-12-16T00:00:00.000Z';
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

/** An EIP-191 signature as wallets write it: 0x r || s || v (27/28). */
function personalSign(message: string): { address: string; signature: string } {
  const recovered = secp256k1.sign(eip191Digest(Buffer.from(message)), SECRET, {
    format: 'recovered',
    prehash: false,
  });
  const rs = Buffer.from(recovered.subarray(1));
  const v = Buffer.from([recovered[0] + 27]);
  const pub = secp256k1.getPublicKey(SECRET, false).subarray(1);
  return {
    address: `0x${Buffer.from(keccak_256(pub).subarray(12)).toString('hex')}`,
    signature: `0x${Buffer.concat([rs, v]).toString('hex')}`,
  };
}

const EVM_NETWORKS = [
  ...Object.keys(CROSS_CHAIN_EVM_CHAIN_IDS),
  'hood',
  'hypercore',
].filter((n, i, all) => all.indexOf(n) === i && n !== 'monad');

describe('verifyWalletMessage', () => {
  it('covers every wallet chain', () => {
    // A malformed signature is refused, never thrown, on each of them.
    for (const chain of WALLET_CHAINS) {
      expect(verifyWalletMessage(chain, 'x', MESSAGE, 'junk')).toBe(false);
    }
  });

  it.each(EVM_NETWORKS)('verifies EIP-191 personal_sign on %s', (chain) => {
    const { address, signature } = personalSign(MESSAGE);
    expect(
      verifyWalletMessage(chain as 'eth', address, MESSAGE, signature),
    ).toBe(true);
    expect(
      verifyWalletMessage(chain as 'eth', address, 'other', signature),
    ).toBe(false);
  });

  it('keeps the four chains on their own verifiers', () => {
    const account = StrKey.encodeEd25519PublicKey(
      Buffer.from(ed25519.getPublicKey(SECRET)),
    );
    const stellar = Buffer.from(
      ed25519.sign(Buffer.from(MESSAGE), SECRET),
    ).toString('base64');
    expect(verifyWalletMessage('stellar', account, MESSAGE, stellar)).toBe(
      true,
    );
    const { address, signature } = personalSign(MESSAGE);
    expect(verifyWalletMessage('arc', address, MESSAGE, signature)).toBe(true);
  });

  it('verifies Fogo as Solana signs, and NEAR implicit accounts', () => {
    const key = ed25519.getPublicKey(SECRET);
    const sig = Buffer.from(
      ed25519.sign(Buffer.from(MESSAGE), SECRET),
    ).toString('base64');
    expect(verifyWalletMessage('fogo', encodeBase58(key), MESSAGE, sig)).toBe(
      true,
    );
    expect(
      verifyWalletMessage(
        'near',
        Buffer.from(key).toString('hex'),
        MESSAGE,
        sig,
      ),
    ).toBe(true);
    expect(verifyWalletMessage('solana', encodeBase58(key), MESSAGE, sig)).toBe(
      true,
    );
  });

  it('routes each family to its own format', () => {
    // Fixtures from each family's spec: the same key and message.
    expect(
      verifyWalletMessage(
        'btc',
        '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH',
        MESSAGE,
        'H7oAbAQlAiAa+5I+3qKz9gnn1hajCbRjDt8m6TpkusJjWDkruSE1Pr+/4pnMw3wxQdMMwY2+OuC9Uy/tGiXu1do=',
      ),
    ).toBe(true);
    expect(
      verifyWalletMessage(
        'tron',
        'TK31Bs4p7BZionueRbSrG5ZTfxPyHCLy3a',
        MESSAGE,
        '0xc49c2d28164d3bdf672c91e1e9dc7e80a7bf18be3d2cb42e057da131176edf29125b1053863c32f33cffc1de2b83f2da7588c987e29e301d8cc06dff3add98171c',
      ),
    ).toBe(true);
    const key = Buffer.from(ed25519.getPublicKey(SECRET)).toString('hex');
    const sig = Buffer.from(
      ed25519.sign(Buffer.from(MESSAGE), SECRET),
    ).toString('hex');
    expect(
      verifyWalletMessage(
        'aptos',
        '0xb6bbeddd149a70b603089e5a1e4e259c39d6cbfb0139265b1d4bd79eaf790b03',
        MESSAGE,
        `${key}:${sig}`,
      ),
    ).toBe(true);
    expect(
      verifyWalletMessage(
        'ton',
        'UQAr-0CWw3flKJwG-ko4i67ZVCHJdgDqEaYKYIoUIVSFtYhX',
        MESSAGE,
        `${key}:${sig}`,
      ),
    ).toBe(true);
    // The Bitcoin signature is no Litecoin one: each coin signs its own magic.
    expect(
      verifyWalletMessage(
        'ltc',
        'LVuDpNCSSj6pQ7t9Pv6d6sUkLKoqDEVUnJ',
        MESSAGE,
        'H7oAbAQlAiAa+5I+3qKz9gnn1hajCbRjDt8m6TpkusJjWDkruSE1Pr+/4pnMw3wxQdMMwY2+OuC9Uy/tGiXu1do=',
      ),
    ).toBe(false);
  });
});
