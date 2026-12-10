/** Defaults applied when the corresponding environment variable is unset. */
import type { StellarNetwork } from '@/config/configuration';

/**
 * The file the environment is read from when `ENV_FILE` is unset. Local instances
 * beside the first (`npm run dev:local`) read it too, with their differences
 * already in the environment.
 */
export const DEFAULT_ENV_FILE = '.env';

/**
 * The hosted checkout a Stellar payment link with a merchant fee opens
 * (`PAYMENT_LINK_CHECKOUT_URL`): the payments site of the developer platform.
 */
export const DEFAULT_PAYMENT_LINK_CHECKOUT_URL =
  'https://payments.cosmospay.lat';

export const DEFAULT_SWAP_FEE_BPS = 65;
export const DEFAULT_SWAP_SLIPPAGE_BPS = 50;
export const DEFAULT_SWAP_MAX_SLIPPAGE_BPS = 500;

/** Public Horizon endpoints, per network. */
export const DEFAULT_HORIZON: Record<StellarNetwork, string> = {
  public: 'https://horizon.stellar.org',
  testnet: 'https://horizon-testnet.stellar.org',
};

/**
 * Public Solana RPC endpoints, per network tier (`public` → mainnet-beta,
 * `testnet` → devnet). Rate-limited hard: fine for a trial, not for production
 * traffic — set `SOLANA_RPC_URL_MAINNET` to a provider's endpoint.
 */
export const DEFAULT_SOLANA_RPC: Record<StellarNetwork, string> = {
  public: 'https://api.mainnet-beta.solana.com',
  testnet: 'https://api.devnet.solana.com',
};

/**
 * The Soroban RPC private payments (ZK payments) read the confidential token through, per network
 * tier, when `ZK_PAYMENTS_<NETWORK>_RPC_URL` is unset. SDF runs a public one on
 * testnet only; mainnet has no default, so a mainnet deployment must name a
 * provider's endpoint (`zk-payments-env.ts` refuses to boot without one).
 */
export const DEFAULT_ZK_PAYMENTS_RPC: Record<StellarNetwork, string> = {
  public: '',
  testnet: 'https://soroban-testnet.stellar.org',
};

/**
 * The Soroban RPC for Stellar mainnet, used when `STELLAR_RPC_URL_MAINNET` is
 * unset. SDF runs no public mainnet RPC; this is Gateway.fm's public endpoint,
 * one of the two that answered USDT0's OFT simulations on 2026-10-25 (the other
 * is `https://mainnet.sorobanrpc.com`). It is rate limited and comes with no
 * service level: fine for a trial, but production should set a provider's
 * endpoint. Every call checks the node's passphrase before trusting it.
 */
export const DEFAULT_STELLAR_RPC_MAINNET =
  'https://soroban-rpc.mainnet.stellar.gateway.fm';

/**
 * The USDC bridge's public attestation API (Circle's Iris), used when
 * `CCTP_IRIS_API_URL` is unset: the forwarding fee of a USDC transfer out of
 * Stellar, and the state of the message a burn sent. It takes no key. Mainnet
 * only, like the transfers it prices (`src/cctp/`).
 */
export const DEFAULT_CCTP_IRIS_API_URL = 'https://iris-api.circle.com';

/**
 * Budget for one call to the attestation API (`CCTP_IRIS_TIMEOUT_MS`): a fee
 * table or one message. Slower than that is the API in trouble, and the quote
 * or status read that asked answers 504.
 */
export const DEFAULT_CCTP_IRIS_TIMEOUT_MS = 10_000;

/** Monad's public RPC endpoints, per network tier (mainnet, testnet). */
export const DEFAULT_MONAD_RPC: Record<StellarNetwork, string> = {
  public: 'https://rpc.monad.xyz',
  testnet: 'https://testnet-rpc.monad.xyz',
};

/**
 * Budget for one JSON-RPC call to Solana, Monad or Arc. A single read (a
 * transaction, a block number, a page of logs) — slower than that is an RPC
 * provider in trouble, and the observer retries on its next tick.
 */
export const DEFAULT_CHAIN_RPC_TIMEOUT_MS = 10_000;

/**
 * Blocks one `eth_getLogs` may span. Monad's public RPC refuses anything wider
 * ("eth_getLogs is limited to a 100 range"); a paid provider usually allows
 * more, and raising it lets the observer catch up in fewer calls.
 */
export const DEFAULT_MONAD_LOG_BLOCK_RANGE = 100;

/**
 * Arc's public RPC endpoints, per network tier (docs.arc.io, "Connect to
 * Arc"). Every call checks `eth_chainId` against `ARC_CHAIN_IDS` first.
 */
export const DEFAULT_ARC_RPC: Record<StellarNetwork, string> = {
  public: 'https://rpc.mainnet.arc.io',
  testnet: 'https://rpc.testnet.arc.io',
};

/**
 * Blocks one `eth_getLogs` may span on Arc. The public endpoints answered a
 * 10,000-block range and refused 10,001 ("requested range too large", both
 * tiers, 2026-11-18); half of that leaves room for a provider with a lower
 * cap, and at ~0.5 s a block it is still about 40 minutes of chain a call.
 */
export const DEFAULT_ARC_LOG_BLOCK_RANGE = 5_000;

// --- Rate limiting ---

/**
 * How often rolled-over rate-limit windows are deleted. Ten minutes: the table
 * only ever holds live and just-expired windows, so there is no backlog to race
 * and no reason to wake up more often than that.
 */
export const DEFAULT_RATE_LIMIT_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Upstream budget for one call to Google or GitHub during a wallet sign-in.
 *
 * Short: these are a token exchange and a profile read
 * against two of the most available endpoints on the internet, and the person is
 * watching a spinner in a browser that just came back from a consent screen.
 */
export const DEFAULT_WALLET_AUTH_TIMEOUT_MS = 10_000;

/** Sweeper cadence for expiring stale sign-in handshakes and login codes. */
export const DEFAULT_WALLET_AUTH_SWEEP_INTERVAL_MS = 60_000;

/** How long a recovery server waits on Horizon, the OIDC provider or the mailer. */
export const DEFAULT_RECOVERY_TIMEOUT_MS = 10_000;

/** Sweeper cadence for expired recovery codes and spent ID-token records. */
export const DEFAULT_RECOVERY_SWEEP_INTERVAL_MS = 60_000;

/**
 * Stellar's public network passphrase, spelled out rather than imported so this
 * data-only module takes no runtime dependency on the SDK. Pinned against the
 * SDK's `Networks.PUBLIC` in `identity-env.spec.ts`.
 */
export const NETWORK_PASSPHRASE_PUBLIC =
  'Public Global Stellar Network ; September 2015';

/** Stellar's test network passphrase, pinned the same way. */
export const NETWORK_PASSPHRASE_TESTNET = 'Test SDF Network ; September 2015';

/** Each network's passphrase, for defaults that follow `STELLAR_NETWORK`. */
export const NETWORK_PASSPHRASE: Record<StellarNetwork, string> = {
  public: NETWORK_PASSPHRASE_PUBLIC,
  testnet: NETWORK_PASSPHRASE_TESTNET,
};

/** DeFindex's hosted API, used when `DEFINDEX_BASE_URL` is unset. */
export const DEFAULT_DEFINDEX_BASE_URL = 'https://api.defindex.io';

/**
 * Upstream budget for one DeFindex call. Building a vault deposit simulates a
 * Soroban transaction on DeFindex's side, which is slower than a plain read.
 */
export const DEFAULT_DEFINDEX_TIMEOUT_MS = 30_000;

/**
 * Upstream budget for one call to the P2P marketplace (native plugin `eldorado`):
 * its market reads and its buy quote are plain reads, and a slower answer is
 * better cut than left hanging the dashboard's form.
 */
export const DEFAULT_ELDORADO_TIMEOUT_MS = 10_000;

/**
 * Where the P2P marketplace publishes the keys its webhooks are signed with
 * (native plugin `eldorado`), per network of the deployment's keys, used when
 * `ELDORADO_WEBHOOK_JWKS_URL_*` is unset: mainnet's API and the sandbox's.
 */
export const DEFAULT_ELDORADO_WEBHOOK_JWKS_URL: Record<StellarNetwork, string> =
  {
    public: 'https://api.eldorado.io/api/.well-known/jwks.json',
    testnet: 'https://api-testnet.eldorado.io/api/.well-known/jwks.json',
  };

/**
 * The bank transfer provider's API (native plugin `koywe`) when
 * `KOYWE_API_URL` / `KOYWE_SANDBOX_API_URL` is unset: production serves the
 * `public` network's requests, the sandbox the `testnet` ones.
 */
export const DEFAULT_KOYWE_API_URL: Record<StellarNetwork, string> = {
  public: 'https://api.koywe.com',
  testnet: 'https://api-sandbox.koywe.com',
};

/**
 * The amounts a payment request may ask by bank transfer, in ARS, when
 * `KOYWE_MIN_ARS` / `KOYWE_MAX_ARS` are unset: below a thousand pesos the
 * conversion's fixed costs eat the charge; five million is about where an
 * individual's transfer starts drawing a bank's extra checks.
 */
export const DEFAULT_KOYWE_MIN_ARS = 1000;
export const DEFAULT_KOYWE_MAX_ARS = 5_000_000;

/**
 * Where the sandbox converts every test request (`KOYWE_SANDBOX_NETWORK`,
 * `KOYWE_SANDBOX_TOKEN` unset): the sandbox delivers no real crypto, and the
 * test requests are on chains it does not serve (Arbitrum Sepolia).
 */
export const DEFAULT_KOYWE_SANDBOX_NETWORK = 'POLYGON';
export const DEFAULT_KOYWE_SANDBOX_TOKEN = 'USDT';

/**
 * The regional payments partner's API (native plugin `manteca`) when
 * `MANTECA_API_URL` / `MANTECA_SANDBOX_API_URL` is unset: production serves the
 * `public` network's requests, the sandbox (where no real money moves) the
 * `testnet` ones. Both from the provider's authentication guide.
 */
export const DEFAULT_MANTECA_API_URL: Record<StellarNetwork, string> = {
  public: 'https://api.manteca.dev',
  testnet: 'https://sandbox.manteca.dev',
};

/**
 * The most a DeFindex transaction may charge its signer in fees, in stroops
 * (1 XLM), when `DEFINDEX_MAX_FEE_STROOPS` is unset: the inclusion fee and the
 * Soroban resource fee together. A deposit that invests through a Blend
 * strategy simulated on mainnet at 0.32 to 0.45 XLM (2026-11-01), and 1 XLM is
 * also the ceiling the wallet itself enforces before it signs one
 * (`MAX_FEE_STROOPS` in its `defindexGuard.ts`), so a build above it is one no
 * Cosmos wallet would sign anyway.
 */
export const DEFAULT_DEFINDEX_MAX_FEE_STROOPS = 10_000_000;

/**
 * Trustless Work's V1 API per network, used when `TRUSTLESS_WORK_BASE_URL_*` is
 * unset. The keys differ per network too (each is generated at
 * dapp.trustlesswork.com for one of them).
 */
export const DEFAULT_TRUSTLESS_WORK_BASE_URL: Record<StellarNetwork, string> = {
  public: 'https://api.trustlesswork.com',
  testnet: 'https://dev.api.trustlesswork.com',
};

/**
 * Upstream budget for one Trustless Work call. A build simulates a Soroban
 * transaction and `send-transaction` waits for the ledger, so it is slower than
 * a plain read; DeFindex's budget, for the same kind of work.
 */
export const DEFAULT_TRUSTLESS_WORK_TIMEOUT_MS = 30_000;

/**
 * Cosmos Pay's share of a protected payment, in basis points, when
 * `TRUSTLESS_WORK_PLATFORM_FEE_BPS` is unset: 1.65%. The product price is 1.95%
 * in total, and Trustless Work's contract takes its fixed 0.30% on top of
 * whatever platform fee the contract names (product owner, 2026-11-02).
 */
export const DEFAULT_TRUSTLESS_WORK_PLATFORM_FEE_BPS = 165;

/**
 * The most a built protected payment transaction may charge its signer, in stroops (2 XLM),
 * when `TRUSTLESS_WORK_MAX_FEE_STROOPS` is unset: inclusion and Soroban resource
 * fee together. Twice DeFindex's ceiling because one of the envelopes is a
 * contract deploy, which pays for a new contract instance and its storage; the
 * buyer's and merchant's calls cost a fraction of it.
 */
export const DEFAULT_TRUSTLESS_WORK_MAX_FEE_STROOPS = 20_000_000;

/** The NEAR Intents 1Click API, used when `NEAR_INTENTS_BASE_URL` is unset. */
export const DEFAULT_NEAR_INTENTS_BASE_URL = 'https://1click.chaindefuser.com';

/**
 * Upstream budget for one 1Click call. A live quote asks the solver network for
 * a price and derives a deposit address, which takes a few seconds on a good
 * day; slower than this is 1Click in trouble, and the caller gets a 504.
 */
export const DEFAULT_NEAR_INTENTS_TIMEOUT_MS = 20_000;

/** Read timeout for a sandbox test-network RPC (SANDBOX_RPC_TIMEOUT_MS). */
export const DEFAULT_SANDBOX_RPC_TIMEOUT_MS = 15_000;

/**
 * Default slippage for a cross-chain swap, in bps. Higher than a Stellar path
 * payment's: the price is fixed at quote time but the swap settles after the
 * deposit confirms on the origin chain, and 1Click refunds rather than fills
 * below the minimum — so a tight default refunds honest swaps in a moving market.
 */
export const DEFAULT_CROSS_CHAIN_SLIPPAGE_BPS = 100;

/** The most slippage a caller may ask for on a cross-chain swap, in bps. */
export const DEFAULT_CROSS_CHAIN_MAX_SLIPPAGE_BPS = 500;

/**
 * How long a cross-chain deposit address accepts the deposit, in seconds. Half
 * an hour covers a wallet round-trip on Stellar, Solana and Monad, which all
 * finalize in seconds; past it 1Click refunds whatever arrives.
 */
export const DEFAULT_CROSS_CHAIN_DEADLINE_SECONDS = 30 * 60;

/** Jupiter's Swap API, used when `JUPITER_BASE_URL` is unset: the keyless tier. */
export const DEFAULT_JUPITER_BASE_URL = 'https://lite-api.jup.ag/swap/v1';

/** Kuru Flow's API (Monad), used when `KURU_BASE_URL` is unset. */
export const DEFAULT_KURU_BASE_URL = 'https://ws.kuru.io';

/**
 * Upstream budget for one aggregator call (Jupiter or Kuru Flow). A quote is a
 * route search and a swap build simulates the transaction; both answer in well
 * under a second when healthy.
 */
export const DEFAULT_SWAP_AGGREGATOR_TIMEOUT_MS = 15_000;

/**
 * How long the dashboard's analytics reads (`/v1/summary`, `/v1/summary/series`, `/v1/balances`)
 * reuse an answer per consumer and network. The dashboard asks for the same figures from every
 * view, tab and poll; ten seconds collapses those into one computation while a new payment still
 * shows up in the next poll. 0 turns the cache off.
 */
export const DEFAULT_ANALYTICS_CACHE_TTL_MS = 10_000;

/**
 * How often the platform metrics job wakes up. Each daily source runs once a day
 * (once the day before is over, then only to retry a failure), so a wake-up with
 * nothing due costs one small read; a quarter of an hour completes "yesterday"
 * soon after midnight UTC and lets a long on-chain backfill go on in steps.
 */
export const DEFAULT_PLATFORM_METRICS_INTERVAL_MS = 15 * 60_000;

/** The web zones whose daily traffic is kept when `PLATFORM_METRICS_CLOUDFLARE_ZONES` is unset. */
export const DEFAULT_PLATFORM_METRICS_WEB_ZONES = 'cosmospay.lat,cosmosapp.lat';
