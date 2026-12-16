import { ed25519 } from '@noble/curves/ed25519.js';
import { p256 } from '@noble/curves/nist.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { normalizeSuiAddress } from '@/sandbox-settlement/sandbox-sui.codec';

/**
 * Signed messages on Sui: a personal message, what every Sui wallet's
 * `signPersonalMessage` produces.
 *
 *   intent message = [3, 0, 0] || BCS(vector<u8> msg)    (PersonalMessage intent)
 *   digest         = BLAKE2b-256(intent message)
 *   signature      = base64( flag || sig || public key )  (Sui's serialized form)
 *
 * The serialized signature carries its key, so the address is rebuilt from it:
 * BLAKE2b-256(flag || public key). Ed25519 signs the digest itself; secp256k1 and
 * secp256r1 sign SHA-256 of it. Multisig, zkLogin and passkey signatures are not
 * single keys and do not verify here.
 */

/** Sui's signature scheme flags and their public key sizes. */
const SUI_SCHEMES = {
  0x00: { publicKeyLength: 32 },
  0x01: { publicKeyLength: 33 },
  0x02: { publicKeyLength: 33 },
} as const;
type SuiFlag = keyof typeof SUI_SCHEMES;

/** BCS's ULEB128 length prefix. */
function uleb128(n: number): number[] {
  const out: number[] = [];
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
  return out;
}

export function suiPersonalMessageDigest(message: Uint8Array): Uint8Array {
  const intent = Uint8Array.from([
    3,
    0,
    0,
    ...uleb128(message.length),
    ...message,
  ]);
  return blake2b(intent, { dkLen: 32 });
}

/** The address a scheme flag and public key control: BLAKE2b-256(flag || key). */
export function suiAddressOfKey(flag: number, publicKey: Uint8Array): string {
  const data = Uint8Array.from([flag, ...publicKey]);
  return `0x${Buffer.from(blake2b(data, { dkLen: 32 })).toString('hex')}`;
}

/** Does a serialized Sui `signature` (base64) prove that `address` signed `message`? */
export function verifySuiMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    const raw = Buffer.from(signature, 'base64');
    const flag = raw[0] as SuiFlag;
    const scheme = SUI_SCHEMES[flag];
    if (!scheme || raw.length !== 1 + 64 + scheme.publicKeyLength) return false;
    const sig = raw.subarray(1, 65);
    const publicKey = raw.subarray(65);
    if (suiAddressOfKey(flag, publicKey) !== normalizeSuiAddress(address)) {
      return false;
    }
    const digest = suiPersonalMessageDigest(message);
    if (flag === 0x00) return ed25519.verify(sig, digest, publicKey);
    // `prehash` (the default) hashes the digest with SHA-256, as Sui does.
    const curve = flag === 0x01 ? secp256k1 : p256;
    return curve.verify(sig, digest, publicKey);
  } catch {
    return false;
  }
}
