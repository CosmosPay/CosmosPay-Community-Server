import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { UpstreamStatusError } from '@/common/upstream-http';
import {
  decimalString,
  hintOf,
  isPositive,
} from '@/native-plugins/manteca/local-decimal';
import { mantecaRefusal } from '@/native-plugins/manteca/local-verification';
import {
  ACCOUNT_COUNTERPARTY_HINT_LENGTH,
  ACCOUNT_STATUS_OF,
  ACCOUNT_TRANSFER_DIRECTION_OF,
  ACCOUNT_TRANSFER_STATUS_OF,
  ACCOUNT_TRANSITIONS,
  ACCOUNT_STATUSES,
  type AccountStatus,
  type AccountTransferDirection,
  type AccountTransferStatus,
} from '@/native-plugins/manteca/manteca.constants';

/**
 * Local accounts, as pure rules: reading the partner's account, transfer and
 * return records, which status moves are applied, and the views. Every field
 * of a record is checked before use: a record that lacks one reads as null.
 */

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const date = (value: unknown): Date | null => {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** What the partner said of a local account (its answer, or the `VIRTUAL_ACCOUNT_STATUS_UPDATE` data). */
export interface AccountSnapshot {
  providerId: string | null;
  externalId: string | null;
  status: AccountStatus | null;
  rail: string | null;
  address: string | null;
  alias: string | null;
  qrCode: string | null;
  currency: string | null;
}

export function readAccount(value: unknown): AccountSnapshot {
  const data = record(value);
  const status = text(data.status);
  return {
    providerId: text(data.id),
    externalId: text(data.externalId),
    status: status ? (ACCOUNT_STATUS_OF[status.toUpperCase()] ?? null) : null,
    rail: text(data.bank),
    address: text(data.address),
    alias: text(data.alias),
    qrCode: text(data.qrCode),
    currency: text(data.currency)?.toUpperCase() ?? null,
  };
}

/** Whether an account may move from `from` to `to` (staying put is always allowed: a refresh). */
export function accountMoveAllowed(
  from: AccountStatus,
  to: AccountStatus,
): boolean {
  return from === to || ACCOUNT_TRANSITIONS[from].includes(to);
}

/** A stored status as one of the known ones (an unknown value reads as `pending`). */
export function accountStatusOf(value: string): AccountStatus {
  return (ACCOUNT_STATUSES as readonly string[]).includes(value)
    ? (value as AccountStatus)
    : 'pending';
}

/**
 * Maps the partner's refusal to open an account. `BANK_ACCOUNT_EXISTS` is
 * the caller's to resolve first (it may be this very account, opened by a
 * call whose answer was lost).
 */
export function accountRefusal(failure: UpstreamStatusError): ApiError {
  if (failure.status === 409 && failure.mentions('OWNER_CONFLICT')) {
    return ApiError.conflict(
      ApiErrorCode.IdentityInUse,
      'This tax id already holds local accounts under another owner at the partner.',
    );
  }
  if (failure.status === 409 && failure.mentions('USER_STATUS')) {
    return ApiError.conflict(
      ApiErrorCode.VerificationRequired,
      'Your verification does not cover a local account yet: check GET /v1/local-payments/verification.',
    );
  }
  if (failure.status === 409 && failure.mentions('BANK_ACCOUNT_EXISTS')) {
    return existsElsewhere();
  }
  return mantecaRefusal(
    failure,
    'The regional payments partner refused to open this account.',
  );
}

export function existsElsewhere(): ApiError {
  return ApiError.conflict(
    ApiErrorCode.LocalAccountExists,
    'You already hold a local account in this currency, opened outside this Cosmos Pay account.',
  );
}

/** A transfer as the partner reported it (`VIRTUAL_ACCOUNT_TRANSFER_STATUS`, or its answer). */
export interface TransferSnapshot {
  id: string | null;
  direction: AccountTransferDirection | null;
  status: AccountTransferStatus | null;
  currency: string | null;
  amount: string | null;
  filledAmount: string | null;
  from: string | null;
  to: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export function readTransfer(value: unknown): TransferSnapshot {
  const data = record(value);
  const type = text(data.type)?.toUpperCase();
  const status = text(data.status)?.toUpperCase();
  return {
    id: text(data.id),
    direction: type ? (ACCOUNT_TRANSFER_DIRECTION_OF[type] ?? null) : null,
    status: status ? (ACCOUNT_TRANSFER_STATUS_OF[status] ?? null) : null,
    currency: text(data.currency)?.toUpperCase() ?? null,
    amount: decimalString(data.amount),
    filledAmount: decimalString(data.filledAmount),
    from: text(data.from),
    to: text(data.to),
    createdAt: date(data.creationTime),
    updatedAt: date(data.updatedAt),
  };
}

/** The account a transfer moved money into or out of: its `to` for a deposit, its `from` for a withdrawal. */
export function ownAddressOf(transfer: TransferSnapshot): string | null {
  return transfer.direction === 'deposit' ? transfer.to : transfer.from;
}

/** The last characters of the other side's account: all a transfer keeps of it. */
export function counterpartyHintOf(transfer: TransferSnapshot): string | null {
  const other = transfer.direction === 'deposit' ? transfer.from : transfer.to;
  return other ? hintOf(other, ACCOUNT_COUNTERPARTY_HINT_LENGTH) : null;
}

/** A return of a transfer (`VIRTUAL_ACCOUNT_TRANSFER_REVERTED`). */
export interface ReversalSnapshot {
  transferId: string | null;
  reversalId: string | null;
  /** What is still delivered after this return. */
  filledAmount: string | null;
}

export function readReversal(value: unknown): ReversalSnapshot {
  const data = record(value);
  return {
    transferId: text(data.transferId),
    reversalId: text(data.reversalId),
    filledAmount: decimalString(data.filledAmount),
  };
}

/** Whether a return left nothing delivered: the transfer is `cancelled`. */
export function fullyReturned(filledAmount: string): boolean {
  return !isPositive(filledAmount);
}

/** A local account row, as every use of it loads it. */
export interface AccountRow {
  id: string;
  consumerId: string;
  network: string;
  currency: string;
  status: string;
  providerAccountId: string | null;
  rail: string | null;
  address: string | null;
  alias: string | null;
  qrCode: string | null;
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AccountView {
  id: string;
  currency: string;
  status: AccountStatus;
  /** What the person shares to be paid; null until the account is active. */
  details: {
    rail: string | null;
    address: string;
    alias: string | null;
    qrCode: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

/** The person's view: the account's details are shown only once it can receive money. */
export function toAccountView(row: AccountRow): AccountView {
  const status = accountStatusOf(row.status);
  return {
    id: row.id,
    currency: row.currency,
    status,
    details:
      status === 'active' && row.address
        ? {
            rail: row.rail,
            address: row.address,
            alias: row.alias,
            qrCode: row.qrCode,
          }
        : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface TransferRow {
  id: string;
  direction: string;
  status: string;
  currency: string;
  amount: string;
  filledAmount: string;
  counterpartyHint: string | null;
  providerCreatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TransferView {
  id: string;
  direction: string;
  status: string;
  currency: string;
  amount: string;
  filledAmount: string;
  counterpartyHint: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toTransferView(row: TransferRow): TransferView {
  return {
    id: row.id,
    direction: row.direction,
    status: row.status,
    currency: row.currency,
    amount: row.amount,
    filledAmount: row.filledAmount,
    counterpartyHint: row.counterpartyHint,
    createdAt: (row.providerCreatedAt ?? row.createdAt).toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
