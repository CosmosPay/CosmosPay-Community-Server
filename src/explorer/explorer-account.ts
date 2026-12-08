import { NATIVE_ASSET_CODES, isChain } from '@/chains/chains.constants';
import {
  type ExplorerNetworkId,
  walletNetworkOf,
} from '@/explorer/explorer-networks';
import { EXPLORER_WALLET_SOURCE } from '@/explorer/explorer.constants';

/**
 * The shape `GET /v1/explorer/account` answers, and the pure rules that build
 * it. No Prisma and no Nest here, so the spec reaches every rule directly.
 */

/** One wallet of the caller's Cosmos Wallet account. */
export interface ExplorerWallet {
  /** The chain the wallet row records: `stellar` | `solana` | `monad` | `arc`. */
  chain: string;
  /** Its chain's mainnet explorer id (`walletNetworkOf`), or null. */
  network: ExplorerNetworkId | null;
  address: string;
  /** No label is stored for a wallet today; reserved for one. */
  label: string | null;
  source: typeof EXPLORER_WALLET_SOURCE;
}

/** One thing the caller did through a Cosmos product, from this service's own records. */
export interface ExplorerActivity {
  /** The record's id in its own table. */
  id: string;
  /** The product: `swaps`, `pay`, `bridge`, `liquidity`, `ramps`, `protected-payments`. */
  product: string;
  /** A short machine word for what happened, e.g. `swap`, `cross_chain_swap`. */
  kind: string;
  network: ExplorerNetworkId | null;
  /** Only once a transaction reached its network; never a hash built and not sent. */
  txHash: string | null;
  /** A decimal string in the asset's own units. */
  amount: string | null;
  /** The asset's code (`XLM`, `USDC`), never a contract address. */
  asset: string | null;
  /** The record's own status, lower-case. */
  status: string;
  /** ISO 8601. */
  createdAt: string;
}

export interface ExplorerAccount {
  wallets: ExplorerWallet[];
  activity: ExplorerActivity[];
}

/** What a caller without a verified email, or without an account, is answered. */
export function emptyAccount(): ExplorerAccount {
  return { wallets: [], activity: [] };
}

/** A wallet as the account and its backups store it. */
export interface StoredWallet {
  chain: string;
  address: string;
}

/**
 * The key two wallets are one by. An EVM address is the same account in any
 * letter case (EIP-55 is a checksum, not an identity), so it is compared
 * lower-cased; every other chain's address is case-sensitive (Solana's base58)
 * or upper-case by definition (Stellar's StrKey), and compared as stored.
 */
function walletKey(network: string | null, address: string): string {
  const id = /^0x[0-9a-fA-F]{40}$/.test(address)
    ? address.toLowerCase()
    : address;
  return `${network ?? ''}|${id}`;
}

/**
 * The account's wallets: the address it signed up with first, then each backed
 * up wallet in the order given, one per (network, address). Nothing of the
 * backup but its chain and address is read: the sealed box never leaves the
 * service.
 */
export function walletsOf(
  account: StoredWallet,
  backups: readonly StoredWallet[],
): ExplorerWallet[] {
  const seen = new Set<string>();
  const wallets: ExplorerWallet[] = [];
  for (const { chain, address } of [account, ...backups]) {
    if (!address) continue;
    const network = walletNetworkOf(chain);
    const key = walletKey(network, address);
    if (seen.has(key)) continue;
    seen.add(key);
    wallets.push({
      chain,
      network,
      address,
      label: null,
      source: EXPLORER_WALLET_SOURCE,
    });
  }
  return wallets;
}

/**
 * The newest `limit` events across every source, newest first. A tie on time
 * is broken by id, so two replicas answer the same page in the same order.
 */
export function latestActivity(
  lists: readonly (readonly ExplorerActivity[])[],
  limit: number,
): ExplorerActivity[] {
  return lists
    .flat()
    .sort((a, b) =>
      a.createdAt === b.createdAt
        ? a.id < b.id
          ? 1
          : -1
        : a.createdAt < b.createdAt
          ? 1
          : -1,
    )
    .slice(0, limit);
}

/**
 * An asset as a code: the chain's own coin for `native`, the stored code for
 * anything else that reads as one, and null for a contract address or a mint,
 * which the response never passes off as a code.
 */
export function assetCode(asset: string | null, chain: string): string | null {
  if (!asset) return null;
  if (asset === 'native')
    return isChain(chain) ? NATIVE_ASSET_CODES[chain] : null;
  return /^[A-Za-z0-9.$-]{1,12}$/.test(asset) ? asset : null;
}
