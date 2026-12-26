import { ApiError } from '@/common/errors/api-error';
import type { MerchantFeeTerms } from '@/common/merchant-fee/merchant-fee';
import { MAX_STROOPS } from '@/stellar/stellar.constants';
import {
  requireStellarAmount,
  splitStellarMerchantFee,
} from '@/stellar/stellar-amount';

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return (err as ApiError).getResponse() as { code: string; message: string };
  }
  throw new Error('expected a refusal');
};

const terms = (over: Partial<MerchantFeeTerms>): MerchantFeeTerms => ({
  bps: 0,
  fixed: 0n,
  wallet: 'GARMB7W3FCR3GKIM3FLWVJASC2PUZ4VHUJZTNJVWWKNTCJNKO6TBCT76',
  paidBy: 'recipient',
  ...over,
});

describe('requireStellarAmount', () => {
  it('reads what Stellar can carry, its two ends included', () => {
    expect(requireStellarAmount('0.0000001')).toBe(1n);
    expect(requireStellarAmount('922337203685.4775807')).toBe(MAX_STROOPS);
  });

  it.each(['0', '0.0', '0.0000000', '000'])(
    'refuses %s as not above zero',
    (amount) => {
      expect(refusal(() => requireStellarAmount(amount))).toMatchObject({
        code: 'invalid_amount',
        message: 'amount must be greater than zero',
      });
    },
  );

  it.each(['922337203685.4775808', '9'.repeat(40), '1.12345678', '-1', ''])(
    'refuses %s as not a Stellar amount, naming the field',
    (amount) => {
      const { code, message } = refusal(() =>
        requireStellarAmount(amount, 'shares'),
      );
      expect(code).toBe('invalid_amount');
      expect(message).toMatch(/^shares is not a Stellar amount/);
    },
  );
});

describe('splitStellarMerchantFee', () => {
  it('leaves an amount without a fee whole', () => {
    expect(splitStellarMerchantFee(MAX_STROOPS, null)).toEqual({
      fee: 0n,
      net: MAX_STROOPS,
      total: MAX_STROOPS,
    });
  });

  it('refuses a fee on top that no longer fits, and allows the last that does', () => {
    const payer = terms({ fixed: 10n, paidBy: 'payer' });
    expect(splitStellarMerchantFee(MAX_STROOPS - 10n, payer).total).toBe(
      MAX_STROOPS,
    );
    expect(
      refusal(() => splitStellarMerchantFee(MAX_STROOPS - 9n, payer)).code,
    ).toBe('invalid_amount');
  });

  it('keeps the refusals every merchant fee has', () => {
    expect(
      refusal(() => splitStellarMerchantFee(5n, terms({ fixed: 5n }))).message,
    ).toBe('amount is too small to cover the merchant fee');
  });
});
