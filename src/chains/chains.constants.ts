import type { StellarNetwork } from '@/config/configuration';

/**
 * The chains this service settles payments on, signs wallets in with and
 * resolves aliases to. Stellar is the original and the default: a request that
 * names no chain means Stellar, so every integration written before the others
 * existed keeps working unchanged.
 *
 * Each chain is served on two network tiers, picked by the caller's API key
 * exactly as for Stellar — a `prod` key reaches the chain's mainnet, a `dev` key
 * its test network — and stored in the same `network` column (`public` /
 * `testnet`) so filters and analytics read one vocabulary for all of them.
 *
 * Arc (Circle's EVM chain, USDC as its gas coin) is settled natively like
 * Monad, but the cross-chain route does not reach it and it has no swap venue:
 * see {@link SWAP_CHAINS} and `RouteChain` in `cross-chain-swaps.constants`.
 */
export const CHAINS = ['stellar', 'solana', 'monad', 'arc'] as const;
export type Chain = (typeof CHAINS)[number];

/** What a request that names no chain means. */
export const DEFAULT_CHAIN: Chain = 'stellar';

/** The chains that are not Stellar — the ones added beside it. */
export type OtherChain = Exclude<Chain, 'stellar'>;

export function isChain(value: unknown): value is Chain {
  return (
    typeof value === 'string' && (CHAINS as readonly string[]).includes(value)
  );
}

/** How each chain's own documentation names each network tier. */
export const CHAIN_NETWORK_NAMES: Record<
  Chain,
  Record<StellarNetwork, string>
> = {
  stellar: { public: 'public', testnet: 'testnet' },
  solana: { public: 'mainnet-beta', testnet: 'devnet' },
  monad: { public: 'mainnet', testnet: 'testnet' },
  arc: { public: 'mainnet', testnet: 'testnet' },
};

/** Each chain's name, as errors and catalogs write it. */
export const CHAIN_DISPLAY_NAMES: Record<Chain, string> = {
  stellar: 'Stellar',
  solana: 'Solana',
  monad: 'Monad',
  arc: 'Arc',
};

/**
 * The chains with a same-chain swap venue (`/v1/swaps`): the Stellar DEX and
 * one `ChainSwapVenue` per other entry. Arc has none: no aggregator builds
 * swaps there, so a swap request naming it is refused by validation.
 */
export const SWAP_CHAINS = [
  'stellar',
  'solana',
  'monad',
] as const satisfies readonly Chain[];
export type SwapChain = (typeof SWAP_CHAINS)[number];

/** The swap chains other than Stellar: one `ChainSwapVenue` each. */
export type SwapVenueChain = Exclude<SwapChain, 'stellar'>;

export function isSwapChain(value: unknown): value is SwapChain {
  return (
    typeof value === 'string' &&
    (SWAP_CHAINS as readonly string[]).includes(value)
  );
}

/**
 * The native coin's ticker, per chain: what `assetCode` may say for it. On
 * Arc the native coin IS USDC: a payment link there charges it through its
 * ERC-20 interface (`EVM_NATIVE_TOKEN_INTERFACES`), so `USDC`, `native` and an
 * omitted asset all store that contract, in its 6 decimals.
 */
export const NATIVE_ASSET_CODES: Record<Chain, string> = {
  stellar: 'XLM',
  solana: 'SOL',
  monad: 'MON',
  arc: 'USDC',
};

/**
 * Decimal places of each chain's native coin: stroops, lamports, wei. A token
 * carries its own (an SPL mint's `decimals`, an ERC-20's `decimals()`), read
 * from the chain when an intent is created. Arc's native USDC has 18, like any
 * EVM coin; its ERC-20 interface, which payment links use, has 6.
 */
export const NATIVE_DECIMALS: Record<Chain, number> = {
  stellar: 7,
  solana: 9,
  monad: 18,
  arc: 18,
};

/**
 * Monad's EIP-155 chain ids. Not configurable, on purpose: the id goes into
 * every EIP-681 link and is what makes a wallet pay on Monad rather than on
 * whichever chain it has open, so it must be the chain's, not an operator's
 * typo. The RPC client checks `eth_chainId` against it before trusting a node
 * (verified against rpc.monad.xyz → 0x8f and testnet-rpc.monad.xyz → 0x279f).
 */
export const MONAD_CHAIN_IDS: Record<StellarNetwork, number> = {
  public: 143,
  testnet: 10143,
};

/**
 * Arc's EIP-155 chain ids, not configurable for the reason Monad's are not.
 * Checked against Arc's own docs (docs.arc.io, "Connect to Arc") and the nodes
 * on 2026-11-18: rpc.mainnet.arc.io → 0x13b2, rpc.testnet.arc.io → 0x4cef52.
 */
export const ARC_CHAIN_IDS: Record<StellarNetwork, number> = {
  public: 5042,
  testnet: 5042002,
};

/**
 * Solana genesis hashes, per tier. The RPC client compares `getGenesisHash`
 * with these before trusting a node, so an operator who points the mainnet URL
 * at devnet gets a 503 instead of payment links that settle on the wrong
 * cluster.
 */
export const SOLANA_GENESIS_HASHES: Record<StellarNetwork, string> = {
  public: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  testnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
};

/**
 * Most decimals a token may declare and still be accepted. 18 is the ERC-20
 * convention and above every SPL mint in use; a contract that answers more is
 * either broken or hostile, and amounts in it cannot be written down sanely.
 */
export const MAX_TOKEN_DECIMALS = 18;

/**
 * Largest JSON-RPC body read from a node. A `getTransaction` with its logs and
 * token balances is tens of kilobytes; a page of `eth_getLogs` over one block
 * range is similar. Anything near this is a node misbehaving, and reading it
 * whole would put an operator's memory at the mercy of the RPC provider.
 */
export const CHAIN_RPC_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/**
 * Networks a payment link settles on whose wallets cannot sign in here. Aleo:
 * its signatures (Schnorr over its own curve, Poseidon hashing) have no verifier
 * under a licence this service ships (only a GPL one exists, declined 2026-12-16).
 * Every other payment network is a wallet chain (`WALLET_CHAINS`).
 */
export const WALLET_UNSIGNABLE_NETWORKS = ['aleo'] as const;
