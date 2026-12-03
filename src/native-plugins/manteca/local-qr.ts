import { createHash } from 'node:crypto';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { UpstreamStatusError } from '@/common/upstream-http';
import { decimalString } from '@/native-plugins/manteca/local-decimal';
import { mantecaRefusal } from '@/native-plugins/manteca/local-verification';
import {
  QR_DESTINATION_REFUSALS,
  QR_LOCK_FALLBACK_TTL_MS,
  QR_PAYMENT_STATUSES,
  type QrPaymentStatus,
} from '@/native-plugins/manteca/manteca.constants';

/**
 * A QR payment's rules, pure: what is read of the partner's lock, how a
 * refusal of a destination is told, and what a caller is shown.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

/** A lock, as far as this service reads it. */
export interface LockSnapshot {
  /** Empty when the destination has no amount of its own (a partial lock). */
  code: string | null;
  rail: string | null;
  recipientName: string | null;
  /** The merchant's tax id's last three digits. */
  recipientIdHint: string | null;
  /** What the merchant receives. */
  localAmount: string | null;
  localCurrency: string | null;
  /** What it costs, in the stablecoin paid with. */
  assetAmount: string | null;
  asset: string | null;
  /** Local money per stablecoin, the person's effective one first. */
  price: string | null;
  expiresAt: Date | null;
}

/**
 * A lock answer. The partner names the merchant's side `paymentAsset*`
 * (what the merchant is paid) and the payer's `paymentAgainst*`.
 */
export function readLock(record: unknown): LockSnapshot {
  const data = isObject(record) ? record : {};
  const legalId = text(data.paymentRecipientLegalId);
  const expiresAt = text(data.expireAt);
  const parsed = expiresAt ? new Date(expiresAt) : null;
  const localAmount = decimalString(data.paymentAssetAmount);
  const assetAmount = decimalString(data.paymentAgainstAmount);
  return {
    code: text(data.code),
    rail: text(data.type) ?? text(data.network),
    recipientName: text(data.paymentRecipientName),
    recipientIdHint: legalId
      ? legalId.replace(/\D/g, '').slice(-3) || null
      : null,
    localAmount: localAmount && localAmount !== '0' ? localAmount : null,
    localCurrency: text(data.paymentAsset)?.toUpperCase() ?? null,
    assetAmount: assetAmount && assetAmount !== '0' ? assetAmount : null,
    asset: text(data.paymentAgainst)?.toUpperCase() ?? null,
    price:
      decimalString(data.paymentEffectivePrice) ??
      decimalString(data.paymentPrice),
    expiresAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : null,
  };
}

/** Until when a lock may be paid: the partner's expiry, or a short fallback from now. */
export function lockDeadline(lock: LockSnapshot, now: Date): Date {
  return lock.expiresAt ?? new Date(now.getTime() + QR_LOCK_FALLBACK_TTL_MS);
}

/** The one thing kept of a destination: its SHA-256 (a key may be a phone, an email or a tax id). */
export function destinationHash(destination: string): string {
  return createHash('sha256').update(destination.trim(), 'utf8').digest('hex');
}

/**
 * A refusal of a lock or a payment as this service's error: a destination
 * the partner cannot pay is `400 payment_destination_invalid` (its reason in
 * our words, never the partner's text); a person not validated is
 * `409 verification_required`; anything else as any partner refusal.
 */
export function qrRefusal(failure: UpstreamStatusError): ApiError {
  const word = QR_DESTINATION_REFUSALS.find((candidate) =>
    failure.mentions(candidate),
  );
  if (word) {
    return ApiError.badRequest(
      ApiErrorCode.PaymentDestinationInvalid,
      DESTINATION_MESSAGES[word],
    );
  }
  if (failure.status === 409 && failure.mentions('USER')) {
    return ApiError.conflict(
      ApiErrorCode.VerificationRequired,
      'Your verification must be active to pay: GET /v1/local-payments/verification.',
    );
  }
  return mantecaRefusal(
    failure,
    'The regional payments partner refused this payment: check the QR or key and the amount.',
  );
}

const DESTINATION_MESSAGES: Record<
  (typeof QR_DESTINATION_REFUSALS)[number],
  string
> = {
  PAYMENT_DESTINATION_NOT_FOUND:
    'This QR or payment key is unknown: check it and try again.',
  PAYMENT_DESTINATION_EXPIRED:
    'This QR has expired or is inactive: ask the merchant for a new one.',
  PAYMENT_MAX_AMOUNT:
    'This amount is over what one payment on this rail may carry.',
  PAYER_NAME_MISMATCH:
    'The payer’s name does not match their tax id at the partner: this QR cannot be paid from this account.',
};

/** A QR payment as the service loads it. */
export interface QrPaymentRow {
  id: string;
  consumerId: string;
  network: string;
  rail: string | null;
  asset: string;
  fundingNetwork: string;
  recipientName: string | null;
  recipientIdHint: string | null;
  localCurrency: string | null;
  localAmount: string | null;
  assetAmount: string | null;
  price: string | null;
  lockCode: string;
  lockExpiresAt: Date;
  syntheticId: string | null;
  status: string;
  depositAddress: string | null;
  refundedAmount: string | null;
  errorCodes: string[];
  providerUpdatedAt: Date | null;
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const STATUS_SET: ReadonlySet<string> = new Set(QR_PAYMENT_STATUSES);

/** What a stored payment reads as now: a preview past its lock is `expired`. */
export function qrStatusOf(row: QrPaymentRow, now: Date): QrPaymentStatus {
  if (row.status === 'previewed') {
    return row.lockExpiresAt.getTime() <= now.getTime()
      ? 'expired'
      : 'previewed';
  }
  return (
    STATUS_SET.has(row.status) ? row.status : 'processing'
  ) as QrPaymentStatus;
}

/** A QR payment, as a caller reads it. */
export interface QrPaymentView {
  id: string;
  status: QrPaymentStatus;
  rail: string | null;
  recipient: { name: string | null; taxIdHint: string | null };
  localCurrency: string | null;
  localAmount: string | null;
  asset: string;
  assetAmount: string | null;
  price: string | null;
  /** Until when a preview may be paid. */
  expiresAt: Date;
  /** While the payment waits for the stablecoin: where to send it. */
  deposit: {
    asset: string;
    amount: string | null;
    address: string;
    network: string;
  } | null;
  refundedAmount: string | null;
  errorCodes: string[];
  createdAt: Date;
  updatedAt: Date;
}

/** What a caller is shown of a QR payment. Never the destination, the lock code or the consumer. */
export function toQrPaymentView(row: QrPaymentRow, now: Date): QrPaymentView {
  const status = qrStatusOf(row, now);
  return {
    id: row.id,
    status,
    rail: row.rail,
    recipient: { name: row.recipientName, taxIdHint: row.recipientIdHint },
    localCurrency: row.localCurrency,
    localAmount: row.localAmount,
    asset: row.asset,
    assetAmount: row.assetAmount,
    price: row.price,
    expiresAt: row.lockExpiresAt,
    deposit:
      status === 'awaiting_deposit' && row.depositAddress
        ? {
            asset: row.asset,
            amount: row.assetAmount,
            address: row.depositAddress,
            network: row.fundingNetwork,
          }
        : null,
    refundedAmount: row.refundedAmount,
    errorCodes: row.errorCodes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The synthetic a refund event names: `data.syntheticId`, a nested
 * `data.synthetic`, or `data.id`. The partner's refund payload is not
 * documented field by field, so each place is tried.
 */
export function refundSyntheticId(
  data: Record<string, unknown>,
): string | null {
  return (
    text(data.syntheticId) ??
    (isObject(data.synthetic) ? text(data.synthetic.id) : null) ??
    text(data.id)
  );
}

/** The amount a refund event reports, in the stablecoin, when it says. */
export function refundAmount(data: Record<string, unknown>): string | null {
  return decimalString(data.amount) ?? decimalString(data.refundedAmount);
}
