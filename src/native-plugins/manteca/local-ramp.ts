import { CROSS_CHAIN_NETWORKS } from '@/cross-chain-swaps/cross-chain-networks';
import {
  decimalString,
  divideDecimals,
  isPositive,
  multiply,
} from '@/native-plugins/manteca/local-decimal';
import {
  RAMP_CRYPTO_NETWORKS,
  RAMP_CURRENCIES,
  RAMP_FIAT_DECIMALS,
  RAMP_TOKEN_DECIMALS,
  type RampAmountUnit,
  type RampAsset,
  type RampCryptoNetwork,
  type RampCurrency,
  type RampSide,
  RAMP_STATUSES,
  type RampStatus,
} from '@/native-plugins/manteca/manteca.constants';

const RAMP_STATUS_SET: ReadonlySet<string> = new Set(RAMP_STATUSES);

/**
 * A ramp's rules, pure: what is read of the partner's synthetic, what a
 * caller is shown, which network and rail a ramp may name, and the estimate.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

const date = (value: unknown): Date | null => {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/** What a synthetic reads as, once checked. */
export interface SyntheticSnapshot {
  id: string | null;
  numberId: string | null;
  externalId: string | null;
  type: string | null;
  /** The partner's status (`ACTIVE`, `COMPLETED`, ...), upper case; null when absent. */
  status: string | null;
  /** The type of the stage in progress (`DEPOSIT`, `ORDER`, `WITHDRAW`, ...), when it can be told. */
  currentStageType: string | null;
  /** Where the money is to be sent: the details' `depositAddress`, else the DEPOSIT stage's `address`. */
  depositAddress: string | null;
  depositAlias: string | null;
  depositExpiresAt: Date | null;
  assetAmount: string | null;
  againstAmount: string | null;
  price: string | null;
  /** The error codes of the stages (`C3`), never their labels. */
  errorCodes: string[];
  updatedAt: Date | null;
}

/** The stages of a synthetic, in order, whether keyed `"1"`, `"2"` or by name. */
function stagesOf(stages: unknown): Record<string, unknown>[] {
  if (Array.isArray(stages)) return stages.filter(isObject);
  if (!isObject(stages)) return [];
  const entries = Object.entries(stages).filter(([, stage]) => isObject(stage));
  const numeric = entries.every(([key]) => /^\d+$/.test(key));
  if (numeric) entries.sort(([a], [b]) => Number(a) - Number(b));
  return entries.map(([, stage]) => stage as Record<string, unknown>);
}

/** The stage in progress: keyed by `currentStage` when the stages are numbered, else by its position. */
function currentStageOf(
  stages: unknown,
  current: unknown,
): Record<string, unknown> | null {
  const index =
    typeof current === 'number'
      ? current
      : typeof current === 'string' && /^\d+$/.test(current)
        ? Number(current)
        : null;
  if (index === null) return null;
  if (isObject(stages) && isObject(stages[String(index)])) {
    return stages[String(index)] as Record<string, unknown>;
  }
  const ordered = stagesOf(stages);
  return ordered.at(index) ?? null;
}

/** A provider stage error (`"C3: Account number does not exist"`) as its code alone (`C3`). */
export function errorCode(value: unknown): string | null {
  const raw = isObject(value) ? text(value.code) : text(value);
  if (!raw) return null;
  const match = /^([A-Z0-9_]{1,32})(?::|$)/.exec(raw.trim());
  return match ? match[1] : null;
}

/** A synthetic (a creation's answer, a read, or a webhook's `data`), as far as this service reads it. */
export function readSynthetic(record: unknown): SyntheticSnapshot {
  const data = isObject(record) ? record : {};
  const details = isObject(data.details) ? data.details : {};
  const stages = stagesOf(data.stages);
  const deposit = stages.find((stage) => stage.stageType === 'DEPOSIT');
  const current = currentStageOf(data.stages, data.currentStage);
  const errorCodes = stages
    .flatMap((stage): unknown[] =>
      Array.isArray(stage.errors) ? (stage.errors as unknown[]) : [],
    )
    .map(errorCode)
    .filter((code): code is string => code !== null);
  return {
    id: text(data.id),
    numberId: text(data.numberId),
    externalId: text(data.externalId),
    type: text(data.type),
    status: text(data.status)?.toUpperCase() ?? null,
    currentStageType: text(current?.stageType)?.toUpperCase() ?? null,
    depositAddress:
      text(details.depositAddress) ?? text(deposit?.address) ?? null,
    depositAlias: text(details.depositAlias),
    depositExpiresAt: date(deposit?.expireAt),
    assetAmount: decimalString(details.assetAmount),
    againstAmount: decimalString(details.againstAmount),
    price: decimalString(details.price),
    errorCodes: [...new Set(errorCodes)],
    updatedAt: date(data.updatedAt),
  };
}

/** What a synthetic means for a ramp. */
export function rampStatusOf(snapshot: SyntheticSnapshot): RampStatus {
  if (snapshot.status === 'COMPLETED') return 'completed';
  if (snapshot.status === 'CANCELLED') return 'cancelled';
  if (snapshot.currentStageType === 'DEPOSIT') return 'awaiting_deposit';
  if (snapshot.status === 'STARTING' && !snapshot.currentStageType) {
    return 'awaiting_deposit';
  }
  return 'processing';
}

/** Why an amount cannot be ordered, or null: it must be positive, and local money has at most two decimals. */
export function amountProblem(
  amount: string,
  unit: RampAmountUnit,
): string | null {
  if (!isPositive(amount)) return 'amount must be greater than zero';
  const fraction = amount.split('.')[1] ?? '';
  if (unit === 'fiat' && fraction.length > RAMP_FIAT_DECIMALS) {
    return `amount in local money has at most ${RAMP_FIAT_DECIMALS} decimals`;
  }
  return null;
}

/** The partner's pair for an asset and a currency (`USDC_ARS`). */
export function rampTicker(asset: RampAsset, currency: RampCurrency): string {
  return `${asset}_${currency}`;
}

/** Why a network cannot carry this ramp, or null when it can. */
export function networkProblem(
  side: RampSide,
  asset: RampAsset,
  network: RampCryptoNetwork,
): string | null {
  const entry = RAMP_CRYPTO_NETWORKS[network];
  if (!(entry.assets as readonly string[]).includes(asset)) {
    return `${asset} is not carried on ${network}: use ${entry.assets.join(' or ')}`;
  }
  if (side === 'sell' && !entry.sell) {
    return `a sale cannot be funded on ${network} yet`;
  }
  return null;
}

/** Whether `address` is an account on the ramp network, by this service's own rule for it. */
export function isRampAddress(
  network: RampCryptoNetwork,
  address: string,
): boolean {
  const rule = CROSS_CHAIN_NETWORKS[RAMP_CRYPTO_NETWORKS[network].addressRule];
  return rule.address.isValid(address);
}

/** The one spelling an address is sent and stored in. */
export function normalizeRampAddress(
  network: RampCryptoNetwork,
  address: string,
): string {
  const rule = CROSS_CHAIN_NETWORKS[RAMP_CRYPTO_NETWORKS[network].addressRule];
  return rule.address.normalize(address);
}

/** The payout rail a sale uses: the one asked, if the currency takes it, else the currency's first. Null when refused. */
export function payoutNetworkOf(
  currency: RampCurrency,
  asked: string | undefined,
): string | null {
  const rails = RAMP_CURRENCIES[currency].payoutNetworks as readonly string[];
  if (!asked) return rails[0];
  return rails.includes(asked) ? asked : null;
}

/** An estimate of the other side of an order, from one price. */
export interface RampEstimate {
  fiatAmount: string;
  tokenAmount: string;
}

/**
 * The other side of an order at `price` (local money per token). Rounded
 * against the person, as the partner's own order would be: the local money a
 * purchase costs rounds up, the tokens it buys and the local money a sale
 * pays round down, the tokens a sale needs round up.
 */
export function estimate(
  side: RampSide,
  unit: RampAmountUnit,
  amount: string,
  price: string,
): RampEstimate | null {
  if (unit === 'fiat') {
    const tokens = divideDecimals(
      amount,
      price,
      RAMP_TOKEN_DECIMALS,
      side === 'buy' ? 'down' : 'up',
    );
    return tokens === null
      ? null
      : { fiatAmount: decimalString(amount) ?? amount, tokenAmount: tokens };
  }
  const fiat = multiply(
    amount,
    price,
    RAMP_FIAT_DECIMALS,
    side === 'buy' ? 'up' : 'down',
  );
  return fiat === null
    ? null
    : { fiatAmount: fiat, tokenAmount: decimalString(amount) ?? amount };
}

/**
 * The price a side trades at, from the partner's price record: the person's
 * effective price (their fees applied) when present, else the plain one.
 * `buy` is what a purchase pays per token, `sell` what a sale receives.
 */
export function sidePrice(record: unknown, side: RampSide): string | null {
  const data = isObject(record) ? record : {};
  for (const key of ['effectivePrice', 'price']) {
    const prices = data[key];
    if (isObject(prices)) {
      const value = decimalString(prices[side]);
      if (value && value !== '0') return value;
    }
  }
  const flat = decimalString(data[side]);
  return flat && flat !== '0' ? flat : null;
}

/** A partner user's deposit address on `cryptoNetwork` (`addresses.depositAddresses`), or null. */
export function depositAddressOf(
  user: unknown,
  cryptoNetwork: string,
): string | null {
  const addresses =
    isObject(user) && isObject(user.addresses) ? user.addresses : null;
  const deposits =
    addresses && isObject(addresses.depositAddresses)
      ? addresses.depositAddresses
      : null;
  return deposits ? text(deposits[cryptoNetwork]) : null;
}

/** A ramp as the service loads it. */
export interface RampRow {
  id: string;
  consumerId: string;
  network: string;
  side: string;
  asset: string;
  currency: string;
  cryptoNetwork: string;
  address: string | null;
  payoutNetwork: string | null;
  payoutHint: string | null;
  amountUnit: string;
  amount: string;
  requestHash: string;
  syntheticId: string | null;
  status: string;
  depositAddress: string | null;
  depositAlias: string | null;
  depositExpiresAt: Date | null;
  fiatAmount: string | null;
  tokenAmount: string | null;
  price: string | null;
  errorCodes: string[];
  providerUpdatedAt: Date | null;
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Where and how much to send for a ramp to go ahead. */
export interface RampDepositView {
  /** `fiat`: local money, to a bank account, alias or payment code; `crypto`: the stablecoin, on `network`. */
  kind: 'fiat' | 'crypto';
  /** What to send: the currency (a purchase) or the stablecoin (a sale). */
  asset: string;
  /** The amount to send, once the partner priced it; null until then. */
  amount: string | null;
  /** The bank account, payment code or crypto address to send it to. */
  address: string;
  alias: string | null;
  /** The crypto network a sale's stablecoin is sent on; null for local money. */
  network: string | null;
  expiresAt: Date | null;
}

/** A ramp, as a caller reads it. */
export interface RampView {
  id: string;
  side: RampSide;
  status: RampStatus;
  asset: string;
  currency: string;
  network: string;
  /** A purchase: where the stablecoin is delivered. */
  address: string | null;
  /** A sale: the payout rail and the last four characters of the account. */
  payout: { network: string; accountHint: string } | null;
  amountUnit: RampAmountUnit;
  amount: string;
  fiatAmount: string | null;
  tokenAmount: string | null;
  price: string | null;
  /** Null until the partner says where the money goes, and once it arrived. */
  deposit: RampDepositView | null;
  /** The partner's stage error codes (`C3`), for support; empty while healthy. */
  errorCodes: string[];
  createdAt: Date;
  updatedAt: Date;
}

const STATUSES_WITH_DEPOSIT: readonly string[] = ['awaiting_deposit'];

/** What a caller is shown of a ramp. */
export function toRampView(row: RampRow): RampView {
  const side = row.side === 'sell' ? 'sell' : 'buy';
  const deposit =
    row.depositAddress && STATUSES_WITH_DEPOSIT.includes(row.status)
      ? {
          kind: side === 'buy' ? ('fiat' as const) : ('crypto' as const),
          asset: side === 'buy' ? row.currency : row.asset,
          amount: side === 'buy' ? row.fiatAmount : row.tokenAmount,
          address: row.depositAddress,
          alias: row.depositAlias,
          network: side === 'sell' ? row.cryptoNetwork : null,
          expiresAt: row.depositExpiresAt,
        }
      : null;
  return {
    id: row.id,
    side,
    status: (RAMP_STATUS_SET.has(row.status)
      ? row.status
      : 'processing') as RampStatus,
    asset: row.asset,
    currency: row.currency,
    network: row.cryptoNetwork,
    address: row.address,
    payout:
      row.payoutNetwork && row.payoutHint
        ? { network: row.payoutNetwork, accountHint: row.payoutHint }
        : null,
    amountUnit: row.amountUnit === 'token' ? 'token' : 'fiat',
    amount: row.amount,
    fiatAmount: row.fiatAmount,
    tokenAmount: row.tokenAmount,
    price: row.price,
    deposit,
    errorCodes: row.errorCodes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
