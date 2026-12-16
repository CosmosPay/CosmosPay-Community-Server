import {
  computeHashOnElements,
  keccak,
  Signature,
  verify,
} from '@scure/starknet';
import { splitKeyedSignature } from '@/chains/keyed-message-signature';

/**
 * Signed messages on Starknet. Every Starknet account is a contract, and its
 * address is derived from the class it was deployed from, a salt and its
 * constructor arguments (the counterfactual address, the same before and after
 * the deploy). So a signature travels with the account's Stark key
 * (`<stark key hex>:<r || s hex>`, 64 bytes), and the address must be the
 * account the key opens in one of the two classes people's wallets deploy:
 *
 *   - OpenZeppelin's account (what starknet.js documents), salt = key,
 *     constructor `[key]`;
 *   - Argent's account, salt = key, constructor `[Signer::Starknet(key), no guardian]`.
 *
 * The key signs Starknet keccak (Keccak-256 cut to 250 bits) of the message
 * bytes with the Stark curve's ECDSA, as `ec.starkCurve.sign` does. Braavos
 * accounts, accounts deployed with another salt or class, and accounts whose
 * key was changed do not verify here.
 */

/** `"STARKNET_CONTRACT_ADDRESS"` as a field element, the prefix of the address hash. */
const CONTRACT_ADDRESS_PREFIX =
  0x535441524b4e45545f434f4e54524143545f41444452455353n;
/** Addresses live below 2^251 - 256. */
const ADDRESS_BOUND = 2n ** 251n - 256n;

interface StarknetAccountClass {
  classHash: bigint;
  constructorCalldata(key: bigint): bigint[];
}

export const STARKNET_ACCOUNT_CLASSES: Record<
  'openzeppelin' | 'argent',
  StarknetAccountClass
> = {
  openzeppelin: {
    classHash:
      0x061dac032f228abef9c6626f995015233097ae253a7f72d68552db02f2971b8fn,
    constructorCalldata: (key) => [key],
  },
  argent: {
    classHash:
      0x036078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927fn,
    // owner: Signer::Starknet(key) (variant 0), guardian: Option::None (variant 1).
    constructorCalldata: (key) => [0n, key, 1n],
  },
};

const toBigInt = (value: unknown): bigint => {
  if (typeof value === 'bigint') return value;
  const text = String(value);
  return BigInt(text.startsWith('0x') ? text : `0x${text}`);
};

const hashOnElements = (values: bigint[]): bigint =>
  toBigInt(computeHashOnElements(values));

/** The address an account of `accountClass` opened by `key` has, deployed by no one (salt = key). */
export function starknetAccountAddress(
  accountClass: StarknetAccountClass,
  key: bigint,
): bigint {
  const calldataHash = hashOnElements(accountClass.constructorCalldata(key));
  return (
    hashOnElements([
      CONTRACT_ADDRESS_PREFIX,
      0n,
      key,
      accountClass.classHash,
      calldataHash,
    ]) % ADDRESS_BOUND
  );
}

/** Starknet keccak of the message bytes, the field element the key signs. */
export function starknetMessageHash(message: Uint8Array): bigint {
  return keccak(message);
}

/** Does `signature` (`<stark key>:<r || s>`) prove that the Starknet account `address` signed `message`? */
export function verifyStarknetMessage(
  address: string,
  message: Uint8Array,
  signature: string,
): boolean {
  try {
    if (!/^0x[0-9a-fA-F]{1,64}$/.test(address)) return false;
    const keyed = splitKeyedSignature(signature);
    if (
      !keyed ||
      keyed.publicKey.length > 32 ||
      keyed.signature.length !== 64
    ) {
      return false;
    }
    const key = toBigInt(Buffer.from(keyed.publicKey).toString('hex'));
    const account = BigInt(address);
    const owned = Object.values(STARKNET_ACCOUNT_CLASSES).some(
      (c) => starknetAccountAddress(c, key) === account,
    );
    if (!owned) return false;
    const r = toBigInt(
      Buffer.from(keyed.signature.subarray(0, 32)).toString('hex'),
    );
    const s = toBigInt(
      Buffer.from(keyed.signature.subarray(32)).toString('hex'),
    );
    const msgHash = starknetMessageHash(message).toString(16);
    const x = key.toString(16).padStart(64, '0');
    // A Stark key is the x coordinate only; the chain accepts either point on it.
    return ['02', '03'].some((parity) =>
      verify(new Signature(r, s), msgHash, `${parity}${x}`),
    );
  } catch {
    return false;
  }
}
