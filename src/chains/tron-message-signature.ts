import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
import { recoverSecp256k1Account } from '@/chains/message-signature';

/**
 * Signed messages on Tron: TIP-191, what TronLink and TronWeb's
 * `trx.signMessageV2` produce. Ethereum's `personal_sign` with Tron's own
 * prefix, so a signed message can never be a transaction either:
 *
 *   digest = Keccak-256( "\x19TRON Signed Message:\n" + len(msg) + msg )
 *   signature = 0x-hex r || s || v, 65 bytes
 *
 * The signer is recovered like an EVM account; its Tron address is the same 20
 * bytes behind the 0x41 version byte, in base58check.
 */

const base58check = createBase58check(sha256);
const TRON_ADDRESS_VERSION = 0x41;

export function tronMessageDigest(message: Uint8Array): Uint8Array {
  const prefix = Buffer.from(
    `\x19TRON Signed Message:\n${message.length}`,
    'utf8',
  );
  return keccak_256(Buffer.concat([prefix, Buffer.from(message)]));
}

/** The base58check address (`T…`) of a 20-byte account. */
export function tronAddressOf(account: Uint8Array): string {
  return base58check.encode(
    Uint8Array.from([TRON_ADDRESS_VERSION, ...account]),
  );
}

/** Does a TIP-191 `signature` prove that `address` (`T…`) signed `message`? */
export function verifyTronMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  const account = recoverSecp256k1Account(
    tronMessageDigest(message),
    signature,
  );
  return account !== null && tronAddressOf(account) === address;
}
