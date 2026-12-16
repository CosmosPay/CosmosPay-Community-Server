import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { splitKeyedSignature } from '@/chains/keyed-message-signature';

/**
 * Signed messages on TON. A TON address is not a key: it is the hash of the
 * wallet contract's initial state (code + data), and the data holds the key. So
 * a signature travels with its public key (`<key hex>:<signature hex>`, as on the
 * other networks whose address hashes the key), the Ed25519 key signs the message
 * bytes, and the address must be the standard wallet of that key on the basechain:
 * wallet v5r1 (what wallets create today) or v4r2 (the one before it), each with
 * its default wallet id. A wallet of another version or wallet id, or one whose
 * key was changed, does not verify here.
 *
 * Only what those two addresses need of TON's cell hashing is here: an ordinary
 * cell's representation hash (descriptors, padded bits, children's depths and
 * hashes). The wallets' code cells are fixed, so their hash and depth are
 * constants, pinned in the spec against the addresses TON's own SDK computes.
 */

interface TonWallet {
  /** The code cell's representation hash. */
  codeHash: string;
  /** The code cell's depth. */
  codeDepth: number;
  /** The data cell's bits for a public key, as the contract's constructor lays them out. */
  dataBits(publicKey: Uint8Array): number[];
}

function uintBits(value: number, width: number): number[] {
  const out: number[] = [];
  for (let i = width - 1; i >= 0; i--) out.push(Math.floor(value / 2 ** i) % 2);
  return out;
}

function byteBits(data: Uint8Array): number[] {
  return [...data].flatMap((b) => uintBits(b, 8));
}

/** The default wallet id of wallet v4 (subwallet 0 on the basechain). */
const V4_WALLET_ID = 698_983_191;
/** Wallet v5r1's default id on mainnet: network -239, basechain, version 0, subwallet 0. */
const V5R1_WALLET_ID = 2_147_483_409;

export const TON_WALLETS: Record<'v4r2' | 'v5r1', TonWallet> = {
  v4r2: {
    codeHash:
      'feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0',
    codeDepth: 7,
    // seqno, wallet id, key, an empty plugins dictionary.
    dataBits: (key) => [
      ...uintBits(0, 32),
      ...uintBits(V4_WALLET_ID, 32),
      ...byteBits(key),
      0,
    ],
  },
  v5r1: {
    codeHash:
      '20834b7b72b112147e1b2fb457b84e74d1a30f04f737d4f62a668e9552d2b72f',
    codeDepth: 6,
    // signature allowed, seqno, wallet id, key, an empty extensions dictionary.
    dataBits: (key) => [
      1,
      ...uintBits(0, 32),
      ...uintBits(V5R1_WALLET_ID, 32),
      ...byteBits(key),
      0,
    ],
  },
};

/** A cell's data bits as its representation writes them: completed with a 1 and zeros to a byte. */
function paddedBytes(bits: readonly number[]): Uint8Array {
  const padded = [...bits];
  if (padded.length % 8) {
    padded.push(1);
    while (padded.length % 8) padded.push(0);
  }
  const out = new Uint8Array(padded.length / 8);
  padded.forEach((bit, i) => {
    if (bit) out[i >> 3] |= 0x80 >> (i & 7);
  });
  return out;
}

interface CellRef {
  hash: Uint8Array;
  depth: number;
}

/** The representation hash of an ordinary (level 0) cell. */
function cellHash(
  bits: readonly number[],
  refs: readonly CellRef[],
): Uint8Array {
  const d1 = refs.length;
  const d2 = Math.floor(bits.length / 8) + Math.ceil(bits.length / 8);
  const depths = refs.flatMap((r) => [r.depth >> 8, r.depth & 0xff]);
  return sha256(
    Uint8Array.from([
      d1,
      d2,
      ...paddedBytes(bits),
      ...depths,
      ...refs.flatMap((r) => [...r.hash]),
    ]),
  );
}

/** The account hash of `wallet` for `publicKey`: the hash of its StateInit. */
export function tonWalletHash(
  wallet: TonWallet,
  publicKey: Uint8Array,
): Uint8Array {
  const code: CellRef = {
    hash: Uint8Array.from(Buffer.from(wallet.codeHash, 'hex')),
    depth: wallet.codeDepth,
  };
  const data: CellRef = {
    hash: cellHash(wallet.dataBits(publicKey), []),
    depth: 0,
  };
  // StateInit: no split depth, not special, code and data present, no library.
  return cellHash([0, 0, 1, 1, 0], [code, data]);
}

function crc16(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** The basechain account hash of a raw (`0:…`) or user-friendly address, or null. */
export function tonAccountHash(address: string): Uint8Array | null {
  const raw = /^0:([0-9a-fA-F]{64})$/.exec(address);
  if (raw) return Uint8Array.from(Buffer.from(raw[1], 'hex'));
  if (!/^[A-Za-z0-9+/_-]{48}$/.test(address)) return null;
  const bytes = Buffer.from(
    address.replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  );
  if (bytes.length !== 36) return null;
  // Bounceable or not, the test-only bit allowed; workchain 0 only.
  const tag = bytes[0] & 0x7f;
  if ((tag !== 0x11 && tag !== 0x51) || bytes[1] !== 0) return null;
  if (crc16(bytes.subarray(0, 34)) !== bytes.readUInt16BE(34)) return null;
  return Uint8Array.from(bytes.subarray(2, 34));
}

/** Does `signature` (`<key hex>:<signature hex>`) prove that the TON wallet `address` signed `message`? */
export function verifyTonMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    const keyed = splitKeyedSignature(signature);
    const account = tonAccountHash(address);
    if (!keyed || !account || keyed.publicKey.length !== 32) return false;
    const owned = Object.values(TON_WALLETS).some(
      (wallet) =>
        Buffer.compare(
          Buffer.from(tonWalletHash(wallet, keyed.publicKey)),
          Buffer.from(account),
        ) === 0,
    );
    return owned && ed25519.verify(keyed.signature, message, keyed.publicKey);
  } catch {
    return false;
  }
}
