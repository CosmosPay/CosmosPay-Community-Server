/**
 * Constants for USDC transfers out of Stellar through the USDC bridge (Circle's
 * CCTP V2 with its Forwarding Service): the holder's USDC is burned on Stellar
 * and native USDC is minted on the destination network, where the bridge's own
 * relayer submits the mint and takes its fee out of the minted USDC.
 *
 * Every contract id, domain and token below was read from Stellar mainnet on
 * 2026-12-07, not copied from a third party: the TokenMessengerMinter's
 * `get_local_message_transmitter()`, `get_token_decimal_config(USDC)` (7 local
 * decimals, 6 canonical), `get_min_fee(USDC)` (0), `get_max_burn_amount_per_message`
 * and, for each route, `get_remote_token_messenger(domain)` (set) and
 * `get_local_token(domain, token)`, which answers Stellar's USDC contract for
 * exactly the token listed. The units of `amount` and `max_fee` and the auth
 * tree of a router call come from real mainnet transactions (see below).
 */

/** Stellar's domain in the USDC bridge: the source of every transfer here. */
export const CCTP_SOURCE_DOMAIN = 27;

/**
 * The TokenMessengerMinter (`deposit_for_burn_with_hook`). It takes the burn
 * with `transfer_from(spender = itself, from = caller)`, so an `approve` of
 * exactly the burned amount must come first, in the same transaction.
 */
export const CCTP_TOKEN_MESSENGER_MINTER =
  'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL';

/** The MessageTransmitter the TokenMessengerMinter sends through. */
export const CCTP_MESSAGE_TRANSMITTER =
  'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV';

/** USDC on Stellar, as the asset registry lists it (`assets.constants.ts`). */
export const USDC_ASSET_CODE = 'USDC';
export const USDC_ISSUER =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
/** USDC's Stellar Asset Contract: the `burn_token`, and what is approved and moved. */
export const CCTP_USDC_SAC =
  'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';

/**
 * Creit Tech's router (github:Creit-Tech/Stellar-Router-Contract):
 * `exec(caller, invocations: Vec<(Address, Symbol, Vec<Val>)>)` checks
 * `caller.require_auth()` and makes each call in order. Its only function: no
 * admin, no upgrade, so the code a holder authorizes cannot change. A Soroban
 * transaction carries one operation, and this is how the commission, the
 * `approve` and the burn ride in one, atomically. The holder's authorization
 * is a tree the host enforces: `exec` at the root and exactly the three calls
 * under it (a mainnet transfer, 117f0dc0…f4d on 2026-12-07, recorded that
 * tree), so the router can make no other call in the holder's name.
 */
export const CCTP_ROUTER =
  'CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ';

/**
 * Stellar's USDC has 7 decimals and the bridge carries 6
 * (`get_token_decimal_config`): `amount` and `max_fee` are passed in stroops
 * and scaled down, so a burn is a multiple of 10 stroops and the 7th decimal is
 * dust that stays in the account.
 */
export const CCTP_DECIMAL_CONVERSION_RATE = 10n;

/** `get_max_burn_amount_per_message(USDC)` on 2026-12-07: 10,000,000 USDC, in stroops. */
export const CCTP_MAX_BURN_STROOPS = 100_000_000_000_000n;

/**
 * The smallest `amount` a quote or transfer takes: 1 USDC, in stroops. Below
 * it the forwarding fee (0.05 to 0.7 USDC per destination) is most of what is
 * sent, and Ethereum's would leave nothing.
 */
export const CCTP_MIN_AMOUNT_STROOPS = 10_000_000n;

/**
 * The finality the burn asks for: 1000 is the bridge's fast transfer (the
 * attestation does not wait for the source's hard finality). Stellar closes a
 * final ledger every few seconds, and the bridge's fee table from Stellar asks
 * the same fee for 1000 and 2000 (`minimumFee` 0), so the fast one costs
 * nothing more.
 */
export const CCTP_FAST_FINALITY_THRESHOLD = 1000;
/** The standard finality, used only when the fee table offers no fast entry. */
export const CCTP_STANDARD_FINALITY_THRESHOLD = 2000;

/**
 * The Forwarding Service's hook data, version 0: "cctp-forward" padded to 24
 * bytes, a u32 version 0 and a u32 length 0. With it the bridge's relayer
 * mints on the destination and takes its fee from the minted USDC, so nothing
 * is signed there.
 */
export const CCTP_FORWARD_MAGIC = 'cctp-forward';
export const CCTP_FORWARD_HOOK_HEX =
  '636374702d666f72776172640000000000000000000000000000000000000000';

/**
 * How many ledgers the `approve` stays valid: about 80 minutes, longer than an
 * envelope lives (`STELLAR_TX_TIMEOUT`). The burn spends the whole allowance in
 * the same transaction, so nothing is left to expire.
 */
export const CCTP_APPROVE_LEDGER_WINDOW = 1000;

/**
 * What a transfer is expected to take, burn to mint: Stellar is final within a
 * ledger, and the fast attestation plus the relayer's mint add seconds. An
 * estimate shown to the holder, not a bound.
 */
export const CCTP_TIME_ESTIMATE_SECONDS = 60;

/** The address kind each destination takes as its recipient. */
export type CctpRecipientKind = 'evm' | 'solana';

/** One network USDC can be sent to from Stellar. */
export interface CctpRoute {
  /** Display name. */
  name: string;
  /** The bridge's domain id: `destination_domain` of the burn. */
  domain: number;
  /** Native USDC on that network: what is minted. */
  token: string;
  recipient: CctpRecipientKind;
}

/**
 * The networks this service sends USDC to, by the ids cross-chain swaps use.
 * Each one is a domain Stellar's TokenMessengerMinter has a remote messenger
 * for, whose USDC it links to Stellar's (`get_local_token`), and that the
 * forwarding fee table prices from Stellar (19 domains did on 2026-12-07;
 * these are the ones the wallet holds addresses on). In the order the routes
 * endpoint lists them: Ethereum first, then by name.
 */
export const CCTP_ROUTES = {
  eth: {
    name: 'Ethereum',
    domain: 0,
    token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    recipient: 'evm',
  },
  arb: {
    name: 'Arbitrum',
    domain: 3,
    token: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    recipient: 'evm',
  },
  avax: {
    name: 'Avalanche',
    domain: 1,
    token: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',
    recipient: 'evm',
  },
  base: {
    name: 'Base',
    domain: 6,
    token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    recipient: 'evm',
  },
  monad: {
    name: 'Monad',
    domain: 15,
    token: '0x754704bc059f8c67012fed69bc8a327a5aafb603',
    recipient: 'evm',
  },
  op: {
    name: 'Optimism',
    domain: 2,
    token: '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
    recipient: 'evm',
  },
  pol: {
    name: 'Polygon',
    domain: 7,
    token: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
    recipient: 'evm',
  },
  solana: {
    name: 'Solana',
    domain: 5,
    token: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    recipient: 'solana',
  },
} as const satisfies Record<string, CctpRoute>;

export type CctpChainId = keyof typeof CCTP_ROUTES;

/** Every route id, in the order the routes endpoint lists them. */
export const CCTP_CHAIN_IDS = Object.keys(CCTP_ROUTES) as CctpChainId[];

/**
 * Budget for `POST /v1/cctp/quote`, per consumer + client address. One read of
 * the bridge's public fee table (and of Solana when the recipient's token
 * account is asked about); sixty a minute is a price refreshed once a second.
 */
export const CCTP_QUOTE_RATE_LIMIT = {
  name: 'cctp:quote',
  limit: 60,
  windowMs: 60 * 1000,
};

/**
 * Budget for `POST /v1/cctp/transfers`, per consumer + client address. Each
 * build is Horizon reads, the fee table and two RPC calls; twenty a minute is
 * several honest transfers at once from one address.
 */
export const CCTP_CREATE_RATE_LIMIT = {
  name: 'cctp:create',
  limit: 20,
  windowMs: 60 * 1000,
};

/**
 * Budget for `POST /v1/cctp/transfers/submit`, per consumer + client address. A
 * submission and up to {@link CCTP_SUBMIT_WAIT_MS} of polling at the RPC.
 */
export const CCTP_SUBMIT_RATE_LIMIT = {
  name: 'cctp:submit',
  limit: 20,
  windowMs: 60 * 1000,
};

/**
 * Budget for `GET /v1/cctp/transfers/{hash}`, per consumer + client address. A
 * wallet polls it while the message travels, about a minute; one read every
 * half second is far more than that needs.
 */
export const CCTP_STATUS_RATE_LIMIT = {
  name: 'cctp:status',
  limit: 120,
  windowMs: 60 * 1000,
};

/**
 * How long a submission waits for the ledger after the RPC accepts the
 * transaction, and how often it asks. A ledger closes every five to six
 * seconds; a transaction not applied by then answers PENDING and the status
 * read follows it.
 */
export const CCTP_SUBMIT_WAIT_MS = 30_000;
export const CCTP_SUBMIT_POLL_MS = 2_000;

/**
 * The labels of the submit token's key: HKDF-SHA256 of the gateway secret,
 * for this one use, so it is never the secret itself nor another key.
 */
export const CCTP_SUBMIT_TOKEN_KEY_SALT = 'cosmos-pay';
export const CCTP_SUBMIT_TOKEN_KEY_LABEL = 'cctp-submit-token v1';

/**
 * How long an answer of the bridge's attestation API is reused. The API is
 * public and blocks an address for minutes past 35 requests a second, and
 * every wallet quoting or following a transfer reads through this service's
 * address: a fee table changes over minutes and a message over seconds, so a
 * short reuse keeps the whole fleet far under that budget.
 */
export const CCTP_FEE_TABLE_TTL_MS = 10_000;
export const CCTP_MESSAGE_TTL_MS = 3_000;
/** The most answers kept at once; the oldest goes first. */
export const CCTP_IRIS_CACHE_MAX_ENTRIES = 1_000;
