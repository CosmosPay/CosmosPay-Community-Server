import { isChain } from '@/chains/chains.constants';
import { decodeBase58 } from '@/chains/chain-address';
import {
  verifyCardanoMessage,
  verifyMoveMessage,
  verifyNearMessage,
  verifyXrplMessage,
} from '@/chains/keyed-message-signature';
import {
  ed25519Signature,
  verifyEip191,
  verifyMessageSignature,
} from '@/chains/message-signature';
import { verifyStarknetMessage } from '@/chains/starknet-message-signature';
import { verifySuiMessage } from '@/chains/sui-message-signature';
import { verifyTonMessage } from '@/chains/ton-message-signature';
import { verifyTronMessage } from '@/chains/tron-message-signature';
import {
  type UtxoCoin,
  verifyUtxoMessage,
} from '@/chains/utxo-message-signature';
import type { AppOnlyWalletChain, WalletChain } from '@/chains/wallet-chains';
import { ed25519 } from '@noble/curves/ed25519.js';

type MessageVerifier = (
  address: string,
  message: Uint8Array,
  signature: string,
) => boolean;

const utxo =
  (coin: UtxoCoin): MessageVerifier =>
  (address, message, signature) =>
    verifyUtxoMessage(coin, address, message, signature);

/** Fogo runs the Solana VM: its accounts are Ed25519 keys in base58, signing as Solana's do. */
const verifyFogoMessage: MessageVerifier = (address, message, signature) => {
  const key = decodeBase58(address);
  const sig = ed25519Signature(signature);
  return (
    !!key && key.length === 32 && !!sig && ed25519.verify(sig, message, key)
  );
};

/**
 * How a wallet on each chain past the four `CHAINS` signs a sign-in message,
 * in the format its own wallets produce (each file says which):
 *
 *   - the EVM networks: EIP-191 `personal_sign`, 0x-hex (as Monad and Arc);
 *   - the UTXO coins: BIP-137 "Signed Message", base64, each coin's magic line;
 *   - Tron: TIP-191 (`signMessageV2`), 0x-hex;
 *   - Sui: a personal message, Sui's serialized signature in base64;
 *   - Fogo: Ed25519 over the bytes, as Solana;
 *   - NEAR (implicit accounts): Ed25519 over the bytes;
 *   - the XRP Ledger, Aptos, Movement, Cardano, TON and Starknet, whose address
 *     is a hash of the key: `<public key hex>:<signature hex>`.
 *
 * A `Record` over the union, so a payment network added to the wallet chains
 * does not compile until its wallets say how they sign.
 */
const APP_CHAIN_VERIFIERS: Record<AppOnlyWalletChain, MessageVerifier> = {
  eth: verifyEip191,
  base: verifyEip191,
  arb: verifyEip191,
  op: verifyEip191,
  bsc: verifyEip191,
  pol: verifyEip191,
  avax: verifyEip191,
  gnosis: verifyEip191,
  bera: verifyEip191,
  scroll: verifyEip191,
  xlayer: verifyEip191,
  abs: verifyEip191,
  plasma: verifyEip191,
  hood: verifyEip191,
  hypercore: verifyEip191,
  btc: utxo('btc'),
  ltc: utxo('ltc'),
  doge: utxo('doge'),
  bch: utxo('bch'),
  dash: utxo('dash'),
  zec: utxo('zec'),
  xrp: verifyXrplMessage,
  tron: verifyTronMessage,
  ton: verifyTonMessage,
  near: verifyNearMessage,
  sui: verifySuiMessage,
  aptos: verifyMoveMessage,
  movement: verifyMoveMessage,
  starknet: verifyStarknetMessage,
  cardano: verifyCardanoMessage,
  fogo: verifyFogoMessage,
};

/**
 * Does `signature` prove that `address`, on `chain`, signed `message`? The four
 * `CHAINS` keep `verifyMessageSignature` byte for byte. Never throws: a
 * malformed signature is `false`.
 */
export function verifyWalletMessage(
  chain: WalletChain,
  address: string,
  message: Uint8Array | string,
  signature: string,
): boolean {
  if (isChain(chain)) {
    return verifyMessageSignature(chain, address, message, signature);
  }
  try {
    const bytes =
      typeof message === 'string' ? Buffer.from(message, 'utf8') : message;
    return APP_CHAIN_VERIFIERS[chain](address, bytes, signature);
  } catch {
    return false;
  }
}
