import {
  ARC_CHAIN_IDS,
  MONAD_CHAIN_IDS,
  isChain,
} from '@/chains/chains.constants';
import type { StellarNetwork } from '@/config/configuration';
import { CROSS_CHAIN_EVM_CHAIN_IDS } from '@/cross-chain-swaps/cross-chain-swaps.constants';
import {
  isPaymentNetwork,
  type PaymentNetwork,
} from '@/payment-intents/payment-networks';
import { SANDBOX_NETWORKS } from '@/sandbox-settlement/sandbox-settlement.constants';

/**
 * The Cosmos Explorer's network ids: what `network` says in every wallet and
 * activity event `GET /v1/explorer/account` answers. A contract with the
 * explorer (explorer.cosmospay.lat), which names each network once per tier.
 */
export const EXPLORER_NETWORK_IDS = [
  'stellar',
  'stellar-testnet',
  'solana',
  'solana-devnet',
  'monad',
  'monad-testnet',
  'arc',
  'arc-testnet',
  'ethereum',
  'ethereum-sepolia',
  'base',
  'base-sepolia',
  'arbitrum',
  'arbitrum-sepolia',
  'polygon',
  'polygon-amoy',
  'bnb',
  'bnb-testnet',
  'optimism',
  'optimism-sepolia',
  'avalanche',
  'avalanche-fuji',
  'plasma',
  'plasma-testnet',
  'gnosis',
  'gnosis-chiado',
  'scroll',
  'scroll-sepolia',
  'berachain',
  'berachain-bepolia',
  'abstract',
  'abstract-testnet',
  'xlayer',
  'xlayer-testnet',
  'robinhood',
  'robinhood-testnet',
] as const;
export type ExplorerNetworkId = (typeof EXPLORER_NETWORK_IDS)[number];

type TierIds = Record<StellarNetwork, ExplorerNetworkId>;

/**
 * Every network this service records a row on (a `Chain`, or a cross-chain
 * network id from `CROSS_CHAIN_NETWORK_IDS`), and its explorer id on each tier:
 * the `network` column's `public` / `testnet`. Null where the explorer has no
 * such network. A `Record` over `PaymentNetwork`, so a network added to either
 * list does not compile until it is mapped here, even if to null.
 */
export const EXPLORER_NETWORKS: Record<PaymentNetwork, TierIds | null> = {
  stellar: { public: 'stellar', testnet: 'stellar-testnet' },
  solana: { public: 'solana', testnet: 'solana-devnet' },
  monad: { public: 'monad', testnet: 'monad-testnet' },
  arc: { public: 'arc', testnet: 'arc-testnet' },
  eth: { public: 'ethereum', testnet: 'ethereum-sepolia' },
  base: { public: 'base', testnet: 'base-sepolia' },
  arb: { public: 'arbitrum', testnet: 'arbitrum-sepolia' },
  op: { public: 'optimism', testnet: 'optimism-sepolia' },
  bsc: { public: 'bnb', testnet: 'bnb-testnet' },
  pol: { public: 'polygon', testnet: 'polygon-amoy' },
  avax: { public: 'avalanche', testnet: 'avalanche-fuji' },
  gnosis: { public: 'gnosis', testnet: 'gnosis-chiado' },
  bera: { public: 'berachain', testnet: 'berachain-bepolia' },
  scroll: { public: 'scroll', testnet: 'scroll-sepolia' },
  xlayer: { public: 'xlayer', testnet: 'xlayer-testnet' },
  abs: { public: 'abstract', testnet: 'abstract-testnet' },
  plasma: { public: 'plasma', testnet: 'plasma-testnet' },
  hood: { public: 'robinhood', testnet: 'robinhood-testnet' },
  hypercore: null,
  btc: null,
  ltc: null,
  doge: null,
  bch: null,
  dash: null,
  zec: null,
  xrp: null,
  tron: null,
  ton: null,
  near: null,
  sui: null,
  aptos: null,
  movement: null,
  starknet: null,
  cardano: null,
  aleo: null,
  fogo: null,
};

/**
 * The explorer id of a row's network: `network` is a chain or cross-chain
 * network id, `tier` the row's `public` / `testnet`. Null when either is not
 * one this service writes, or the explorer has no such network.
 */
export function explorerNetworkOf(
  network: string,
  tier: string,
): ExplorerNetworkId | null {
  if (!isPaymentNetwork(network)) return null;
  if (tier !== 'public' && tier !== 'testnet') return null;
  return EXPLORER_NETWORKS[network]?.[tier] ?? null;
}

/**
 * A wallet's explorer network: its chain's MAINNET id. A wallet row records a
 * chain and an address but no tier, and the same key is the same account on the
 * chain's test network, so mainnet (what a production wallet uses) is named and
 * the explorer may read the test network for the same address. Null for a chain
 * this service does not know.
 */
export function walletNetworkOf(chain: string): ExplorerNetworkId | null {
  return isChain(chain) ? explorerNetworkOf(chain, 'public') : null;
}

/**
 * EIP-155 chain id to explorer id, derived from the ids this service already
 * checked (against chainlist and each chain's own `eth_chainId`): the
 * cross-chain route's mainnet ids, Monad's and Arc's, and the sandbox's test
 * networks. Never a hand-typed second list.
 */
const EVM_CHAIN_ID_NETWORKS: ReadonlyMap<number, ExplorerNetworkId> = (() => {
  const map = new Map<number, ExplorerNetworkId>();
  for (const [network, chainId] of Object.entries(CROSS_CHAIN_EVM_CHAIN_IDS)) {
    const ids = EXPLORER_NETWORKS[network as PaymentNetwork];
    if (ids) map.set(chainId, ids.public);
  }
  for (const [chain, chainIds] of [
    ['monad', MONAD_CHAIN_IDS],
    ['arc', ARC_CHAIN_IDS],
  ] as const) {
    const ids = EXPLORER_NETWORKS[chain];
    if (!ids) continue;
    map.set(chainIds.public, ids.public);
    map.set(chainIds.testnet, ids.testnet);
  }
  for (const [network, sandbox] of Object.entries(SANDBOX_NETWORKS)) {
    const ids = EXPLORER_NETWORKS[network as PaymentNetwork];
    if (sandbox.kind === 'evm' && ids) map.set(sandbox.chainId, ids.testnet);
  }
  return map;
})();

/** The explorer id of an EVM chain by its EIP-155 id, or null for one it has no entry for. */
export function explorerNetworkOfEvmChainId(
  chainId: number,
): ExplorerNetworkId | null {
  return EVM_CHAIN_ID_NETWORKS.get(chainId) ?? null;
}
