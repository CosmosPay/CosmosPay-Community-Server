import { CROSS_CHAIN_EVM_CHAIN_IDS } from '@/cross-chain-swaps/cross-chain-swaps.constants';
import {
  EXPLORER_NETWORK_IDS,
  EXPLORER_NETWORKS,
  explorerNetworkOf,
  explorerNetworkOfEvmChainId,
  walletNetworkOf,
} from '@/explorer/explorer-networks';

describe('explorer networks', () => {
  it.each([
    ['stellar', 'public', 'stellar'],
    ['stellar', 'testnet', 'stellar-testnet'],
    ['solana', 'testnet', 'solana-devnet'],
    ['monad', 'public', 'monad'],
    ['arc', 'testnet', 'arc-testnet'],
    ['eth', 'public', 'ethereum'],
    ['bsc', 'testnet', 'bnb-testnet'],
    ['pol', 'testnet', 'polygon-amoy'],
    ['avax', 'testnet', 'avalanche-fuji'],
    ['abs', 'public', 'abstract'],
    ['hood', 'testnet', 'robinhood-testnet'],
  ])('maps %s on %s to %s', (network, tier, id) => {
    expect(explorerNetworkOf(network, tier)).toBe(id);
  });

  it.each([
    ['a network the explorer does not have', 'btc', 'public'],
    ['an unknown network', 'dogecoin-classic', 'public'],
    ['an unknown tier', 'stellar', 'futurenet'],
    ['a prototype key', '__proto__', 'public'],
  ])('answers null for %s', (_label, network, tier) => {
    expect(explorerNetworkOf(network, tier)).toBeNull();
  });

  it('names only explorer ids, each at most once', () => {
    const named = Object.values(EXPLORER_NETWORKS).flatMap((ids) =>
      ids ? [ids.public, ids.testnet] : [],
    );
    for (const id of named) expect(EXPLORER_NETWORK_IDS).toContain(id);
    expect(new Set(named).size).toBe(named.length);
    // Every explorer id is reachable from some network this service records.
    expect([...named].sort()).toEqual([...EXPLORER_NETWORK_IDS].sort());
  });

  /* A wallet row has a chain and no tier; the same key is the account on both. */
  it('names a wallet by its chain’s mainnet id', () => {
    expect(walletNetworkOf('stellar')).toBe('stellar');
    expect(walletNetworkOf('solana')).toBe('solana');
    expect(walletNetworkOf('monad')).toBe('monad');
    expect(walletNetworkOf('arc')).toBe('arc');
    expect(walletNetworkOf('eth')).toBeNull();
  });

  it('maps EIP-155 ids from the ids this service already checked', () => {
    expect(explorerNetworkOfEvmChainId(CROSS_CHAIN_EVM_CHAIN_IDS.arb)).toBe(
      'arbitrum',
    );
    expect(explorerNetworkOfEvmChainId(1)).toBe('ethereum');
    expect(explorerNetworkOfEvmChainId(421614)).toBe('arbitrum-sepolia');
    expect(explorerNetworkOfEvmChainId(11155111)).toBe('ethereum-sepolia');
    expect(explorerNetworkOfEvmChainId(143)).toBe('monad');
    expect(explorerNetworkOfEvmChainId(10143)).toBe('monad-testnet');
    expect(explorerNetworkOfEvmChainId(5042002)).toBe('arc-testnet');
    // Listed by the P2P marketplace, unknown to the explorer.
    expect(explorerNetworkOfEvmChainId(42220)).toBeNull();
  });
});
