import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bech32, createBase58check } from '@scure/base';

/**
 * Signed messages on the UTXO coins: BIP-137, the "Signed Message" every
 * Bitcoin-family wallet produces (Bitcoin Core's `signmessage`, Electrum, Trezor,
 * Ledger, and each fork's own client with its own magic line).
 *
 *   digest = SHA-256d( varint(len(magic)) || magic || varint(len(msg)) || msg )
 *   signature = base64( header || r || s ), 65 bytes
 *
 * The header carries the recovery id (`(header - 27) & 3`) and whether the key
 * is compressed (31 and up). The public key is recovered from the signature and
 * the address is rebuilt from it in each single-key form the coin has (P2PKH;
 * P2SH-P2WPKH and P2WPKH where the coin has SegWit; cashaddr on Bitcoin Cash):
 * wallets disagree about which header to write for SegWit addresses (BIP-137's
 * 35-42 or Electrum's 31-34), so the header type is not trusted to pick one.
 *
 * Taproot (`bc1p…`), multisig and script addresses, and Zcash's unified and
 * shielded addresses have no single key a message signature can recover, so they
 * never verify here.
 */
export type UtxoCoin = 'btc' | 'ltc' | 'doge' | 'bch' | 'dash' | 'zec';

interface UtxoMessageParams {
  /** The magic line of the coin's own client (Bitcoin Cash kept Bitcoin's). */
  magic: string;
  /** Base58check version bytes of a P2PKH address. */
  p2pkh: Uint8Array;
  /** Version bytes of a P2SH address wrapping P2WPKH; empty: no SegWit. */
  p2shP2wpkh: readonly Uint8Array[];
  /** Bech32 prefix of a native P2WPKH address; null: no SegWit. */
  bech32Prefix: string | null;
  /** Cashaddr prefix (Bitcoin Cash only). */
  cashaddrPrefix: string | null;
}

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

/**
 * Each coin's message magic and address versions, as its reference client
 * writes them (Dash Core still signs as `DarkCoin`; Litecoin's P2SH addresses
 * use M… since 2017 and the old 3… form is still accepted).
 */
export const UTXO_MESSAGE_PARAMS: Record<UtxoCoin, UtxoMessageParams> = {
  btc: {
    magic: 'Bitcoin Signed Message:\n',
    p2pkh: bytes(0x00),
    p2shP2wpkh: [bytes(0x05)],
    bech32Prefix: 'bc',
    cashaddrPrefix: null,
  },
  ltc: {
    magic: 'Litecoin Signed Message:\n',
    p2pkh: bytes(0x30),
    p2shP2wpkh: [bytes(0x32), bytes(0x05)],
    bech32Prefix: 'ltc',
    cashaddrPrefix: null,
  },
  doge: {
    magic: 'Dogecoin Signed Message:\n',
    p2pkh: bytes(0x1e),
    p2shP2wpkh: [],
    bech32Prefix: null,
    cashaddrPrefix: null,
  },
  bch: {
    magic: 'Bitcoin Signed Message:\n',
    p2pkh: bytes(0x00),
    p2shP2wpkh: [],
    bech32Prefix: null,
    cashaddrPrefix: 'bitcoincash',
  },
  dash: {
    magic: 'DarkCoin Signed Message:\n',
    p2pkh: bytes(0x4c),
    p2shP2wpkh: [],
    bech32Prefix: null,
    cashaddrPrefix: null,
  },
  zec: {
    magic: 'Zcash Signed Message:\n',
    p2pkh: bytes(0x1c, 0xb8),
    p2shP2wpkh: [],
    bech32Prefix: null,
    cashaddrPrefix: null,
  },
};

const base58check = createBase58check(sha256);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Bitcoin's CompactSize length prefix. */
function varint(n: number): Uint8Array {
  if (n < 0xfd) return bytes(n);
  if (n <= 0xffff) return bytes(0xfd, n & 0xff, n >> 8);
  return bytes(0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24);
}

/** The digest a BIP-137 signature signs for `coin`. */
export function utxoMessageDigest(
  coin: UtxoCoin,
  message: Uint8Array,
): Uint8Array {
  const magic = new TextEncoder().encode(UTXO_MESSAGE_PARAMS[coin].magic);
  return sha256(
    sha256(
      concat(varint(magic.length), magic, varint(message.length), message),
    ),
  );
}

const hash160 = (data: Uint8Array): Uint8Array => ripemd160(sha256(data));

/* ---------------------------------------------------------------- cashaddr */

const CASHADDR_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const CASHADDR_GENERATORS = [
  0x98f2bc8e61n,
  0x79b76d99e2n,
  0xf33e5fb3c4n,
  0xae2eabe2a8n,
  0x1e4f43e470n,
];

function cashaddrPolymod(values: readonly number[]): bigint {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i++) {
      if ((c0 >> BigInt(i)) & 1n) c ^= CASHADDR_GENERATORS[i];
    }
  }
  return c ^ 1n;
}

/** The cashaddr of a P2PKH key hash, with its prefix (`bitcoincash:q…`). */
export function cashaddrP2pkh(prefix: string, keyHash: Uint8Array): string {
  // Version byte 0: type P2PKH, hash size 160 bits.
  const payload = bech32.toWords(concat(bytes(0), keyHash));
  const prefixData = [...prefix].map((ch) => ch.charCodeAt(0) & 0x1f);
  const checksum = cashaddrPolymod([
    ...prefixData,
    0,
    ...payload,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
  const words = [...payload];
  for (let i = 0; i < 8; i++) {
    words.push(Number((checksum >> BigInt(5 * (7 - i))) & 0x1fn));
  }
  return `${prefix}:${words.map((w) => CASHADDR_CHARSET[w]).join('')}`;
}

/* ---------------------------------------------------------------- verification */

/** The public key a BIP-137 signature recovers, or null when it is malformed. */
function recoverKey(digest: Uint8Array, signature: string): Uint8Array | null {
  const sig = Buffer.from(signature, 'base64');
  if (sig.length !== 65) return null;
  const header = sig[0];
  if (header < 27 || header > 42) return null;
  const parsed = secp256k1.Signature.fromBytes(sig.subarray(1), 'compact');
  // A high-s signature has a twin that recovers the same key: one consent, one
  // signature (as EIP-191 signatures are checked in `message-signature`).
  if (parsed.hasHighS()) return null;
  const recovery = (header - 27) & 3;
  const compressed = header >= 31;
  return parsed
    .addRecoveryBit(recovery)
    .recoverPublicKey(digest)
    .toBytes(compressed);
}

/** Every single-key address of `publicKey` on `coin`. */
export function utxoAddressesOf(
  coin: UtxoCoin,
  publicKey: Uint8Array,
): string[] {
  const p = UTXO_MESSAGE_PARAMS[coin];
  const keyHash = hash160(publicKey);
  const out = [base58check.encode(concat(p.p2pkh, keyHash))];
  if (p.cashaddrPrefix) out.push(cashaddrP2pkh(p.cashaddrPrefix, keyHash));
  // SegWit outputs take compressed keys only.
  if (publicKey.length === 33) {
    const redeem = hash160(concat(bytes(0x00, 0x14), keyHash));
    for (const version of p.p2shP2wpkh) {
      out.push(base58check.encode(concat(version, redeem)));
    }
    if (p.bech32Prefix) {
      out.push(bech32.encode(p.bech32Prefix, [0, ...bech32.toWords(keyHash)]));
    }
  }
  return out;
}

/** How an address is compared: bech32 and cashaddr are case-insensitive, a cashaddr prefix optional. */
function comparable(coin: UtxoCoin, address: string): string {
  const prefix = UTXO_MESSAGE_PARAMS[coin].cashaddrPrefix;
  if (prefix) {
    const lower = address.toLowerCase();
    return lower.includes(':') ? lower : `${prefix}:${lower}`;
  }
  return /^(bc|ltc)1/i.test(address) ? address.toLowerCase() : address;
}

/** Does a BIP-137 `signature` (base64) prove that `address` on `coin` signed `message`? */
export function verifyUtxoMessage(
  coin: UtxoCoin,
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    const key = recoverKey(utxoMessageDigest(coin, message), signature);
    if (!key) return false;
    const wanted = comparable(coin, address);
    return utxoAddressesOf(coin, key).some(
      (a) => comparable(coin, a) === wanted,
    );
  } catch {
    return false;
  }
}
