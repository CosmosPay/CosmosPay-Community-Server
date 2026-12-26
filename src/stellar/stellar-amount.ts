import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import {
  assertMerchantFeeCovered,
  type MerchantFeeSplit,
  type MerchantFeeTerms,
  splitMerchantFee,
} from '@/common/merchant-fee/merchant-fee';
import { MAX_STROOPS } from '@/stellar/stellar.constants';
import { fromStroops, toStroops } from '@/swaps/swap-math';

/**
 * A request's `amount` in stroops, refused with `400 invalid_amount` when no
 * Stellar operation can carry it: nothing, or more than int64 stroops.
 *
 * The DTOs check how an amount is written, and `"0"` and a 40-digit number are
 * both well written. Past them the SDK's own `TypeError` (and `toStroops`'s
 * `RangeError`) is the first to object, which the caller got as a 500.
 */
export function requireStellarAmount(amount: string, field = 'amount'): bigint {
  let stroops: bigint;
  try {
    stroops = toStroops(amount);
  } catch {
    throw ApiError.badRequest(
      ApiErrorCode.InvalidAmount,
      `${field} is not a Stellar amount (at most 7 decimal places, up to ${fromStroops(MAX_STROOPS)})`,
    );
  }
  if (stroops <= 0n) {
    throw ApiError.badRequest(
      ApiErrorCode.InvalidAmount,
      `${field} must be greater than zero`,
    );
  }
  return stroops;
}

/**
 * {@link splitMerchantFee} on Stellar, with every refusal a split can need: a
 * fee that charges nothing or takes everything (`assertMerchantFeeCovered`),
 * and a fee on top that brings the total above what Stellar can carry.
 */
export function splitStellarMerchantFee(
  stroops: bigint,
  terms: MerchantFeeTerms | null,
): MerchantFeeSplit {
  const split = splitMerchantFee(stroops, terms);
  assertMerchantFeeCovered(split, terms);
  if (split.total > MAX_STROOPS) {
    throw ApiError.badRequest(
      ApiErrorCode.InvalidAmount,
      `amount plus the merchant fee is above the most Stellar can carry (${fromStroops(MAX_STROOPS)})`,
    );
  }
  return split;
}
