import { normalizeAddress } from '@/chains/chain-address';
import {
  CHAINS,
  isChain,
  WALLET_UNSIGNABLE_NETWORKS,
} from '@/chains/chains.constants';
import {
  type PaymentNetwork,
  PAYMENT_NETWORKS,
  paymentAddressRule,
  paymentNetworkName,
} from '@/payment-intents/payment-networks';

/**
 * The chains a wallet signs in on, holds a backup on and proves an address on
 * (`/v1/wallet/*`): every network a payment link settles on, Stellar, Solana,
 * Monad and Arc first, except the ones whose wallets cannot sign here
 * (`WALLET_UNSIGNABLE_NETWORKS`). Derived, never a hand-kept list: a network
 * added to the payment networks is a wallet chain as soon as its wallets have a
 * verifier in `wallet-message-signature` (a `Record` over this union, so it
 * does not compile until they do).
 *
 * Only an isolated wallet app's users hold wallets past the four `CHAINS`
 * (product owner, 2026-12-16: "every network swaps support"): the Cosmos Pay
 * Wallet, and the shared apps whose users sign in through it, hold keys on
 * those four only (`walletChainRefusal`).
 */
export type WalletChain = Exclude<
  PaymentNetwork,
  (typeof WALLET_UNSIGNABLE_NETWORKS)[number]
>;

export const WALLET_CHAINS: readonly WalletChain[] = PAYMENT_NETWORKS.filter(
  (network): network is WalletChain =>
    !(WALLET_UNSIGNABLE_NETWORKS as readonly string[]).includes(network),
);

/** The wallet chains past the Cosmos Pay Wallet's own four. */
export type AppOnlyWalletChain = Exclude<WalletChain, (typeof CHAINS)[number]>;

export function isWalletChain(value: unknown): value is WalletChain {
  return (
    typeof value === 'string' &&
    (WALLET_CHAINS as readonly string[]).includes(value)
  );
}

/** Whether `address` is an account on `chain`: the rule payment links apply there. */
export function isWalletChainAddress(
  chain: WalletChain,
  address: string,
): boolean {
  return paymentAddressRule(chain).isValid(address);
}

/** What an address on `chain` looks like, completing "must be …". */
export function walletChainAddressExpected(chain: WalletChain): string {
  return paymentAddressRule(chain).expected;
}

/**
 * The one spelling an address on `chain` is stored and signed in: on the four
 * `CHAINS` the one every other route uses (EIP-55 on Monad and Arc), so a
 * request on them stays byte for byte what it was; elsewhere the payment
 * network's (lowercase hex and bech32, base58 and base64 kept as written).
 */
export function normalizeWalletAddress(
  chain: WalletChain,
  address: string,
): string {
  return isChain(chain)
    ? normalizeAddress(chain, address)
    : paymentAddressRule(chain).normalize(address);
}

/** The chain's display name (`Bitcoin`, `XRP Ledger`, `Stellar`). */
export function walletChainName(chain: WalletChain): string {
  return paymentNetworkName(chain);
}
