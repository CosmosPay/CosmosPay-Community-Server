/**
 * The `manteca` native plugin's tunables and the provider's own vocabulary.
 *
 * Manteca is the regional payments partner: ramps between local money and
 * stablecoins, local QR payments and virtual accounts across Latin America.
 * This first release serves only what every one of those needs first: the
 * account holder's identity verification (the provider's "end-user" model,
 * where the provider runs the KYC and each person is one provider user).
 */

/** How the logs name the provider. Never a client: see `LOCAL_PAYMENTS_SERVICE`. */
export const MANTECA_PROVIDER = 'Manteca';

/** How a client is told about the provider (`src/common/provider-names.constants.ts`). */
export const LOCAL_PAYMENTS_SERVICE = 'the regional payments partner';

/** The header the provider reads the API key from. */
export const MANTECA_API_KEY_HEADER = 'md-api-key';

/** The header a webhook delivery carries its signature in: hex HMAC-SHA256 under the webhook secret. */
export const MANTECA_SIGNATURE_HEADER = 'md-webhook-signature';

/** A signature as the provider sends it: 64 hex characters. */
export const MANTECA_SIGNATURE_RE = /^[0-9a-fA-F]{64}$/;

/**
 * How long a call to the provider may take. Its documented webhook budget is
 * ten seconds; an API call is held to the same, so a slow provider is a 504
 * and not a request that outlives the client's own timeout.
 */
export const MANTECA_TIMEOUT_MS = 10_000;

/**
 * The countries a person can be verified in, as the provider's `exchange`
 * names them, keyed by ISO 3166-1 alpha-2 (what this API takes). The
 * countries whose local money the provider moves and that its onboarding
 * documents; `GLOBAL` and the European exchanges are left out until a
 * product here needs them.
 */
export const MANTECA_EXCHANGES = {
  AR: 'ARGENTINA',
  BO: 'BOLIVIA',
  BR: 'BRAZIL',
  CL: 'CHILE',
  CO: 'COLOMBIA',
  CR: 'COSTA_RICA',
  GT: 'GUATEMALA',
  MX: 'MEXICO',
  PA: 'PANAMA',
  PE: 'PERU',
  PH: 'PHILIPPINES',
  PY: 'PARAGUAY',
} as const;
export type LocalPaymentsCountry = keyof typeof MANTECA_EXCHANGES;
export const LOCAL_PAYMENTS_COUNTRIES = Object.keys(
  MANTECA_EXCHANGES,
) as LocalPaymentsCountry[];

/**
 * A verification as this service reports it:
 *
 * - `none`: the account has not started one on the key's network;
 * - `onboarding`: the person exists at the provider and has required tasks left;
 * - `active`: every required task is complete, the person may operate;
 * - `inactive`: the provider disabled or blocked the person (a PEP flag waiting
 *   for documentation reads the same until it is approved).
 */
export const VERIFICATION_STATUSES = [
  'none',
  'onboarding',
  'active',
  'inactive',
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** The provider's user statuses, as this service names them. Anything else is not applied. */
export const MANTECA_USER_STATUSES: Record<string, VerificationStatus> = {
  ONBOARDING: 'onboarding',
  ACTIVE: 'active',
  INACTIVE: 'inactive',
};

/** A task's status at the provider. Anything else reads as `pending`. */
export const VERIFICATION_TASK_STATUSES = [
  'pending',
  'in_progress',
  'failed',
  'completed',
  'expired',
] as const;
export type VerificationTaskStatus =
  (typeof VERIFICATION_TASK_STATUSES)[number];

/**
 * The onboarding tasks a caller is told about, by the provider's name. A task
 * the provider adds later is not reported until it has a row here: a client
 * cannot act on a name nobody documented. The values are what the API
 * publishes (lower snake case, naming no provider).
 */
export const MANTECA_TASKS: Record<string, string> = {
  EMAIL_VALIDATION: 'email_validation',
  IDENTITY_DECLARATION: 'identity_declaration',
  BASIC_PERSONAL_DATA_DEFINITION: 'personal_data',
  BASIC_PERSONAL_DATA_DEFINITION_VA: 'personal_data_accounts',
  TYC_ACCEPTANCE: 'terms_acceptance',
  POLITICAL_CONSTRAINTS_VALIDATION: 'political_exposure',
  SECURITY_VALIDATION: 'security_validation',
  BANK_ACCOUNT_DEFINITION: 'bank_account',
  FEP_DOCUMENTATION_VALIDATION: 'fep_documentation',
  PEP_DOCUMENTATION_VALIDATION: 'pep_documentation',
  IDENTITY_VALIDATION: 'identity_document',
  SELFIE_VALIDATION: 'selfie',
  EXTERNAL_LIVENESS_VALIDATION: 'liveness',
};

/** The sides of an identity document, as the provider takes them (a passport sends its page as both). */
export const DOCUMENT_SIDES = ['FRONT', 'BACK'] as const;
export type DocumentSide = (typeof DOCUMENT_SIDES)[number];

/**
 * The file name an upload is announced with: letters, digits, `.`, `_`, `-`
 * and one of the image or PDF extensions the provider reads. The provider
 * keys the stored file by it, so it must say what the file is.
 */
export const DOCUMENT_FILE_NAME_RE =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:jpe?g|png|pdf|heic|webp)$/i;

/**
 * How long the provider's upload link accepts the file, in seconds. Fixed by
 * the provider: reported so a client asks for the link only when the file is
 * in hand.
 */
export const DOCUMENT_UPLOAD_TTL_S = 90;

/**
 * How often a read of a verification that is not yet active may ask the
 * provider again: the webhook says it first, and a page polling the
 * verification must not turn into a client polling the provider.
 */
export const VERIFICATION_REFRESH_MS = 30 * 1000;

/**
 * Starting a verification creates a person at the provider: five a minute is
 * room to fix a typo, not to fill the provider with people.
 */
export const VERIFICATION_RATE_LIMIT = {
  name: 'local-payments:verification',
  limit: 5,
  windowMs: 60 * 1000,
};

/** Upload links: two sides per document, and room to retry a failed upload. */
export const DOCUMENT_RATE_LIMIT = {
  name: 'local-payments:documents',
  limit: 10,
  windowMs: 60 * 1000,
};

/** The webhook events this plugin acts on in this release; every other one is stored and acknowledged. */
export const MANTECA_USER_EVENTS = [
  'USER_ONBOARDING_UPDATE',
  'USER_STATUS_UPDATE',
  'USER_CRIPTO_STATUS_UPDATE',
] as const;

/** The webhook event a synthetic operation (a ramp, a QR payment) reports its progress with. */
export const MANTECA_SYNTHETIC_EVENT = 'SYNTHETIC_STATUS_UPDATE';

/** The longest event name kept (the provider's are short upper-case words). */
export const MANTECA_EVENT_NAME_MAX = 64;

// --- Ramps: local money <-> stablecoins (synthetics `ramp-on` / `ramp-off`) ---

/** The stablecoins a ramp buys or sells. */
export const RAMP_ASSETS = ['USDC', 'USDT'] as const;
export type RampAsset = (typeof RAMP_ASSETS)[number];

/** A purchase (local money in, a stablecoin out) or a sale (a stablecoin in, local money out). */
export const RAMP_SIDES = ['buy', 'sell'] as const;
export type RampSide = (typeof RAMP_SIDES)[number];

/** Which side of the order `amount` names. */
export const RAMP_AMOUNT_UNITS = ['fiat', 'token'] as const;
export type RampAmountUnit = (typeof RAMP_AMOUNT_UNITS)[number];

/**
 * The local currencies a ramp moves, with the payout rails a sale may name
 * (the first is the default) and whether the rail needs a bank code and an
 * account type. The countries the partner pays in and out of instantly
 * (its ramps coverage page); the batch-settled ones are left out until a
 * product here needs them.
 */
export const RAMP_CURRENCIES = {
  ARS: { payoutNetworks: ['BANK_TRANSFER'], bankDetails: false },
  BRL: { payoutNetworks: ['PIX'], bankDetails: false },
  MXN: { payoutNetworks: ['SPEI'], bankDetails: false },
  CLP: { payoutNetworks: ['BANK_TRANSFER'], bankDetails: true },
  PEN: { payoutNetworks: ['BANK_TRANSFER'], bankDetails: false },
  COP: { payoutNetworks: ['BREB', 'BANK_TRANSFER'], bankDetails: false },
} as const;
export type RampCurrency = keyof typeof RAMP_CURRENCIES;
export const RAMP_CURRENCY_CODES = Object.keys(
  RAMP_CURRENCIES,
) as RampCurrency[];

/** Every payout rail any currency names. */
export const RAMP_PAYOUT_NETWORKS = [
  'BANK_TRANSFER',
  'PIX',
  'SPEI',
  'BREB',
] as const;

/** The account types a payout that needs bank details may name (the partner's enum). */
export const RAMP_ACCOUNT_TYPES = [
  'SAVINGS',
  'CHECKING',
  'DEBIT',
  'PHONE',
  'VISTA',
  'MASTER',
  'RUT',
] as const;

/**
 * The networks a stablecoin is delivered on (a purchase) or sent from (a
 * sale), by the partner's name: the assets the partner lists per network,
 * this service's own address rule for it (a cross-chain network id), and
 * whether a sale may be funded on it.
 *
 * A sale on Stellar is off until the partner confirms how a deposit to the
 * person's Stellar address is told apart (a memo): money sent without what
 * it needs is money the partner cannot credit (the question is open with the
 * partner, 2026-12-03).
 */
export const RAMP_CRYPTO_NETWORKS = {
  STELLAR: { assets: ['USDC', 'USDT'], addressRule: 'stellar', sell: false },
  SOLANA: { assets: ['USDC', 'USDT'], addressRule: 'solana', sell: true },
  ETHEREUM: { assets: ['USDC', 'USDT'], addressRule: 'eth', sell: true },
  POLYGON: { assets: ['USDC', 'USDT'], addressRule: 'pol', sell: true },
  BASE: { assets: ['USDC'], addressRule: 'base', sell: true },
  ARBITRUM: { assets: ['USDC'], addressRule: 'arb', sell: true },
  BINANCE: { assets: ['USDC', 'USDT'], addressRule: 'bsc', sell: true },
  TRON: { assets: ['USDT'], addressRule: 'tron', sell: true },
} as const;
export type RampCryptoNetwork = keyof typeof RAMP_CRYPTO_NETWORKS;
export const RAMP_CRYPTO_NETWORK_IDS = Object.keys(
  RAMP_CRYPTO_NETWORKS,
) as RampCryptoNetwork[];

/**
 * A ramp as this service reports it:
 *
 * - `creating`: asked of the partner, no answer yet (read again to see it);
 * - `awaiting_deposit`: waiting for the money (local money for a purchase,
 *   the stablecoin for a sale) at `deposit`;
 * - `processing`: the money arrived, the order and the payout are under way;
 * - `completed`: delivered;
 * - `cancelled`: the partner cancelled it (the money, if any arrived, is
 *   refunded by the partner).
 */
export const RAMP_STATUSES = [
  'creating',
  'awaiting_deposit',
  'processing',
  'completed',
  'cancelled',
] as const;
export type RampStatus = (typeof RAMP_STATUSES)[number];

/** A ramp in one of these is final: never asked about again. */
export const RAMP_FINAL_STATUSES: readonly RampStatus[] = [
  'completed',
  'cancelled',
];

/** How often a read of an open ramp may ask the partner again (the webhook says it first). */
export const RAMP_REFRESH_MS = 15 * 1000;

/** Decimals a local-money amount is entered and estimated with. */
export const RAMP_FIAT_DECIMALS = 2;

/** Decimals a stablecoin amount is entered and estimated with (USDC and USDT on every listed network carry at least 6). */
export const RAMP_TOKEN_DECIMALS = 6;

/** Whole digits an amount may have: a bound on input, never a limit of the partner's. */
export const RAMP_AMOUNT_MAX_DIGITS = 15;

/**
 * Opening a ramp creates an operation at the partner: a person makes a few,
 * and ten a minute is room to retry, not to fill the partner with orders.
 */
export const RAMP_RATE_LIMIT = {
  name: 'local-payments:ramps',
  limit: 10,
  windowMs: 60 * 1000,
};

/** Quotes are read-only but call the partner: a form re-quoting as the user types. */
export const RAMP_QUOTE_RATE_LIMIT = {
  name: 'local-payments:ramp-quotes',
  limit: 60,
  windowMs: 60 * 1000,
};

/** The longest `Idempotency-Key` kept. */
export const RAMP_IDEMPOTENCY_KEY_MAX = 128;

// --- QR payments: paying a merchant's local QR or payment key -----------------

/**
 * The countries a QR or key can be paid in, as the partner's `country` hint
 * names them (needed for some keys: a Bre-B email, a Paraguayan alias).
 */
export const QR_COUNTRIES = {
  AR: 'ARGENTINA',
  BR: 'BRAZIL',
  CO: 'COLOMBIA',
  PE: 'PERU',
  PY: 'PARAGUAY',
  BO: 'BOLIVIA',
} as const;
export type QrCountry = keyof typeof QR_COUNTRIES;
export const QR_COUNTRY_CODES = Object.keys(QR_COUNTRIES) as QrCountry[];

/** The rails a Peruvian phone may be paid through (the partner's `network` hint). */
export const QR_PHONE_NETWORKS = ['YAPE', 'PLIN'] as const;

/**
 * The longest destination taken: a QR payload (EMVCo strings run a few
 * hundred characters; Bolivia's encrypted ones about 400), a key or a phone.
 */
export const QR_DESTINATION_MAX = 1024;

/**
 * A QR payment as this service reports it: `previewed` (the merchant and the
 * amount are known, nothing is paid; `expired` once the partner's lock
 * lapses), then the ramp's own `creating`, `awaiting_deposit`, `processing`,
 * `completed` or `cancelled` (a full refund also reads `cancelled`).
 */
export const QR_PAYMENT_STATUSES = [
  'previewed',
  'expired',
  'creating',
  'awaiting_deposit',
  'processing',
  'completed',
  'cancelled',
] as const;
export type QrPaymentStatus = (typeof QR_PAYMENT_STATUSES)[number];

/** A QR payment in one of these is never asked about again. */
export const QR_FINAL_STATUSES: readonly QrPaymentStatus[] = [
  'expired',
  'completed',
  'cancelled',
];

/**
 * How long a preview may be paid when the partner gives no expiry: its
 * example locks price for about four and a half minutes, and a preview
 * older than that is priced again rather than paid at a stale price.
 */
export const QR_LOCK_FALLBACK_TTL_MS = 4 * 60 * 1000;

/** The partner's refusals of a destination: unknown, expired, over the rail's cap, or the payer's name not the tax id's. */
export const QR_DESTINATION_REFUSALS = [
  'PAYMENT_DESTINATION_NOT_FOUND',
  'PAYMENT_DESTINATION_EXPIRED',
  'PAYMENT_MAX_AMOUNT',
  'PAYER_NAME_MISMATCH',
] as const;

/** Previews call the partner and lock a price: a person scans a few, not hundreds. */
export const QR_PREVIEW_RATE_LIMIT = {
  name: 'local-payments:qr-preview',
  limit: 20,
  windowMs: 60 * 1000,
};

/** Paying moves money: a few a minute. */
export const QR_PAY_RATE_LIMIT = {
  name: 'local-payments:qr-pay',
  limit: 10,
  windowMs: 60 * 1000,
};

/** The webhook event a refund of a QR payment arrives as. */
export const MANTECA_REFUND_EVENT = 'PAYMENT_REFUND';

// --- Local accounts: a bank account of the person's own, in local money -------

/**
 * The currencies a local account is opened in, one account per currency and
 * person: a CVU in Argentina, a PIX key in Brazil, a CLABE (SPEI) in Mexico,
 * a Bre-B key in Colombia.
 */
export const ACCOUNT_CURRENCIES = ['ARS', 'BRL', 'MXN', 'COP'] as const;
export type AccountCurrency = (typeof ACCOUNT_CURRENCIES)[number];

/**
 * A local account as the partner reports it: `pending` while the bank
 * registers it, `active` (it receives money), `failed` (the bank refused to
 * register it; opening it again retries), `inactive` (closed).
 */
export const ACCOUNT_STATUSES = [
  'pending',
  'active',
  'failed',
  'inactive',
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** The partner's account statuses, by name. */
export const ACCOUNT_STATUS_OF: Record<string, AccountStatus> = {
  PENDING: 'pending',
  ACTIVE: 'active',
  FAILED: 'failed',
  INACTIVE: 'inactive',
};

/**
 * Where an account may go from each status. The account event carries no
 * timestamp, so a late `PENDING` must not undo an `ACTIVE`, nor an `ACTIVE`
 * revive a closed account: only these moves are applied.
 */
export const ACCOUNT_TRANSITIONS: Record<
  AccountStatus,
  readonly AccountStatus[]
> = {
  pending: ['active', 'failed', 'inactive'],
  active: ['inactive'],
  failed: ['pending', 'active'],
  inactive: [],
};

/** A transfer into (`deposit`) or out of (`withdrawal`) a local account. */
export const ACCOUNT_TRANSFER_DIRECTIONS = ['deposit', 'withdrawal'] as const;
export type AccountTransferDirection =
  (typeof ACCOUNT_TRANSFER_DIRECTIONS)[number];

/** The partner's transfer types, by name. */
export const ACCOUNT_TRANSFER_DIRECTION_OF: Record<
  string,
  AccountTransferDirection
> = { DEPOSIT: 'deposit', WITHDRAW: 'withdrawal', WITHDRAWAL: 'withdrawal' };

/**
 * A transfer: `pending`, `completed` (a partial return keeps it `completed`
 * with a lower `filledAmount`), `cancelled` (rejected, or returned in full).
 */
export const ACCOUNT_TRANSFER_STATUSES = [
  'pending',
  'completed',
  'cancelled',
] as const;
export type AccountTransferStatus = (typeof ACCOUNT_TRANSFER_STATUSES)[number];

/** The partner's transfer statuses, by name. */
export const ACCOUNT_TRANSFER_STATUS_OF: Record<string, AccountTransferStatus> =
  { PENDING: 'pending', COMPLETED: 'completed', CANCELLED: 'cancelled' };

/** How many characters of a counterparty's account a transfer keeps. */
export const ACCOUNT_COUNTERPARTY_HINT_LENGTH = 4;

/** Opening an account registers one at a bank: a person opens a few, ever. */
export const ACCOUNT_OPEN_RATE_LIMIT = {
  name: 'local-payments:accounts',
  limit: 5,
  windowMs: 60 * 1000,
};

/** The webhook events of local accounts: the account's status, a transfer's, a return of one. */
export const MANTECA_ACCOUNT_EVENT = 'VIRTUAL_ACCOUNT_STATUS_UPDATE';
export const MANTECA_ACCOUNT_TRANSFER_EVENT = 'VIRTUAL_ACCOUNT_TRANSFER_STATUS';
export const MANTECA_ACCOUNT_REVERSAL_EVENT =
  'VIRTUAL_ACCOUNT_TRANSFER_REVERTED';
