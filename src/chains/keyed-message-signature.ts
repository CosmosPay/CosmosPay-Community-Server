import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { bech32 } from '@scure/base';
import { ed25519Signature } from '@/chains/message-signature';
import {
  aptosAddressOfPublicKey,
  aptosLongAddress,
} from '@/sandbox-settlement/sandbox-aptos.codec';
import { nearImplicitAccount } from '@/sandbox-settlement/sandbox-near.codec';
import { xrplAddressOfAccountId } from '@/sandbox-settlement/sandbox-xrpl.codec';

/**
 * Signed messages on the networks whose address is a HASH of the key (the XRP
 * Ledger, Aptos, Movement, Cardano, TON, Starknet): a signature alone cannot
 * name its signer there, so it travels with the public key, as
 *
 *   signature = <public key hex> ":" <signature hex>      (0x prefixes optional)
 *
 * and the address is rebuilt from that key before the signature is checked
 * against it. A key that does not rebuild the address is refused first, so the
 * key in the field is never trusted on its own.
 *
 * NEAR's implicit accounts ARE their key (64 hex), so a NEAR signature is the bare
 * Ed25519 signature. Named NEAR accounts (`alice.near`) hold keys only the chain
 * can list, and do not verify here.
 */

const HEX_RE = /^(?:0x)?((?:[0-9a-fA-F]{2})+)$/;

const fromHex = (value: string): Uint8Array | null => {
  const match = HEX_RE.exec(value);
  return match ? Uint8Array.from(Buffer.from(match[1], 'hex')) : null;
};

/** The public key and signature of a `<key>:<signature>` field, or null. */
export function splitKeyedSignature(
  value: string,
): { publicKey: Uint8Array; signature: Uint8Array } | null {
  const parts = value.split(':');
  if (parts.length !== 2) return null;
  const publicKey = fromHex(parts[0]);
  const signature = fromHex(parts[1]);
  return publicKey && signature ? { publicKey, signature } : null;
}

/* ---------------------------------------------------------------- XRP Ledger */

/**
 * The XRP Ledger, as its libraries sign an arbitrary message (`ripple-keypairs`'
 * `sign`, which wallets build on): an Ed25519 key (33 bytes, 0xED first) signs
 * the bytes; a secp256k1 key (33 bytes compressed) signs SHA-512-half of them,
 * DER-encoded. The classic address is RIPEMD-160(SHA-256(key)).
 */
export function verifyXrplMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    const keyed = splitKeyedSignature(signature);
    if (!keyed || keyed.publicKey.length !== 33) return false;
    const { publicKey, signature: sig } = keyed;
    if (xrplAddressOfAccountId(ripemd160(sha256(publicKey))) !== address) {
      return false;
    }
    if (publicKey[0] === 0xed) {
      return ed25519.verify(sig, message, publicKey.subarray(1));
    }
    if (publicKey[0] !== 0x02 && publicKey[0] !== 0x03) return false;
    return secp256k1.verify(sig, sha512(message).subarray(0, 32), publicKey, {
      prehash: false,
      format: 'der',
    });
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- Aptos, Movement */

/**
 * Aptos and Movement (Movement keeps Aptos' account model): an Ed25519 key signs
 * the message bytes, and a single-key account's address is
 * SHA3-256(key || 0x00). An account whose key was rotated keeps its address but
 * not that relation, so it does not verify here.
 */
export function verifyMoveMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    const keyed = splitKeyedSignature(signature);
    if (!keyed || keyed.publicKey.length !== 32) return false;
    if (
      aptosAddressOfPublicKey(keyed.publicKey) !== aptosLongAddress(address)
    ) {
      return false;
    }
    return ed25519.verify(keyed.signature, message, keyed.publicKey);
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- NEAR */

/** A NEAR implicit account (its 64-hex Ed25519 key) signs the bytes: base64, base58 or hex. */
export function verifyNearMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    if (!/^[0-9a-f]{64}$/.test(address)) return false;
    const publicKey = Uint8Array.from(Buffer.from(address, 'hex'));
    if (nearImplicitAccount(publicKey) !== address) return false;
    const sig = /^(?:0x)?[0-9a-fA-F]{128}$/.test(signature)
      ? fromHex(signature)
      : ed25519Signature(signature);
    return !!sig && ed25519.verify(sig, message, publicKey);
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- Cardano */

/** Shelley address types whose payment part is a key hash (CIP-19): base, pointer, enterprise. */
const CARDANO_KEY_PAYMENT_TYPES = new Set([0, 2, 4, 6]);
const CARDANO_MAINNET = 1;
/** Bech32's default 90-character limit is Bitcoin's; a base address is longer. */
const CARDANO_BECH32_LIMIT = 200;

/** The 28-byte payment key hash of a mainnet `addr1…` address, or null. */
export function cardanoPaymentKeyHash(address: string): Uint8Array | null {
  try {
    const { prefix, words } = bech32.decode(
      address as `${string}1${string}`,
      CARDANO_BECH32_LIMIT,
    );
    if (prefix !== 'addr') return null;
    const raw = bech32.fromWords(words);
    const header = raw[0];
    if ((header & 0x0f) !== CARDANO_MAINNET) return null;
    if (!CARDANO_KEY_PAYMENT_TYPES.has(header >> 4) || raw.length < 29) {
      return null;
    }
    return raw.subarray(1, 29);
  } catch {
    return null;
  }
}

/**
 * Cardano: an Ed25519 key signs the message bytes, and the address's payment
 * part is BLAKE2b-224 of that key. Script addresses have no such key.
 */
export function verifyCardanoMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    const keyed = splitKeyedSignature(signature);
    const keyHash = cardanoPaymentKeyHash(address);
    if (!keyed || !keyHash || keyed.publicKey.length !== 32) return false;
    const expected = blake2b(keyed.publicKey, { dkLen: 28 });
    if (Buffer.compare(Buffer.from(expected), Buffer.from(keyHash)) !== 0) {
      return false;
    }
    return ed25519.verify(keyed.signature, message, keyed.publicKey);
  } catch {
    return false;
  }
}
