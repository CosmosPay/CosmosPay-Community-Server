import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { BalanceEntry } from '@/stellar/account-loader.service';
import {
  minimumBalanceStroops,
  nativeBalanceStroops,
  nativeSellingLiabilitiesStroops,
  type ReserveFields,
} from '@/stellar/account-reserve';
import { fromStroops, toStroops } from '@/swaps/swap-math';

/**
 * Whether the source of a USDC transfer can pay for it, asked of the account
 * Horizon returned before the transaction is handed out. Pure, so each refusal
 * is pinned by a spec. Both are `400`s that say what to do: the network would
 * otherwise take the fee and fail the transaction.
 */

/**
 * The account must trust USDC and hold what the transaction takes from it
 * (the commission and the burn), net of what its open offers already promise
 * to sell.
 */
export function assertHoldsUsdc(
  balances: BalanceEntry[],
  address: string,
  takes: bigint,
): void {
  const line = balances.find(
    (b) => b.asset_code === USDC_ASSET_CODE && b.asset_issuer === USDC_ISSUER,
  );
  if (!line) {
    throw ApiError.badRequest(
      ApiErrorCode.TrustlineMissing,
      `Account ${address} has no trustline for ${USDC_ASSET_CODE}:${USDC_ISSUER}, ` +
        'so it holds no USDC to send. Add the trustline and receive USDC ' +
        'first, then try again.',
    );
  }
  const balance = toStroops(line.balance ?? '0');
  const offers = toStroops(line.selling_liabilities ?? '0');
  const spendable = balance > offers ? balance - offers : 0n;
  if (spendable >= takes) return;
  throw ApiError.badRequest(
    ApiErrorCode.InsufficientBalance,
    `Account ${address} can send ${fromStroops(spendable)} USDC` +
      (offers > 0n
        ? ` (${fromStroops(offers)} of its ${fromStroops(balance)} are held by its open offers)`
        : '') +
      `, but this transfer takes ${fromStroops(takes)}.`,
  );
}

/**
 * The XLM balance must cover the account's minimum balance (the network's
 * reserve), the XLM its open offers hold and the transaction's fee: the
 * bridge's own fee is taken in USDC, so the network fee is all the XLM a
 * transfer spends.
 */
export function assertCanPayNetworkFee(
  account: ReserveFields,
  balances: BalanceEntry[],
  spend: { address: string; networkFee: bigint },
): void {
  const balance = nativeBalanceStroops(balances);
  const minimum = minimumBalanceStroops(account);
  const offers = nativeSellingLiabilitiesStroops(balances);
  const needed = minimum + offers + spend.networkFee;
  if (balance >= needed) return;

  const parts = [`its minimum balance of ${fromStroops(minimum)} XLM`];
  if (offers > 0n) {
    parts.push(`${fromStroops(offers)} XLM held by its open offers`);
  }
  parts.push(`the ${fromStroops(spend.networkFee)} XLM network fee`);
  throw ApiError.badRequest(
    ApiErrorCode.InsufficientBalance,
    `Account ${spend.address} cannot pay this transfer's network fee: it ` +
      `needs ${fromStroops(needed)} XLM (${parts.join(', ')}) but holds ` +
      `${fromStroops(balance)} XLM. Add at least ` +
      `${fromStroops(needed - balance)} XLM to it, then try again.`,
  );
}
