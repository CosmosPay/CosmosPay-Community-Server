import { assertCanPayNetworkFee, assertHoldsUsdc } from '@/cctp/cctp-funds';
import { USDC_ISSUER } from '@/cctp/cctp.constants';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { BalanceEntry } from '@/stellar/account-loader.service';

const ADDRESS = 'GCLPEQDPPJ3MMABUCVPPKVK57ATOK7YKBNOJTWBQYQQMNWTCH4Q7YOEZ';

function usdc(balance: string, selling = '0'): BalanceEntry {
  return {
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: USDC_ISSUER,
    balance,
    selling_liabilities: selling,
  };
}

function xlm(balance: string, selling = '0'): BalanceEntry {
  return {
    asset_type: 'native',
    balance,
    selling_liabilities: selling,
  };
}

function refusal(fn: () => void): { code: string; message: string } {
  try {
    fn();
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        code: err.code,
        message: (err.getResponse() as { message: string }).message,
      };
    }
    throw err;
  }
  throw new Error('expected a refusal');
}

describe('assertHoldsUsdc', () => {
  it('passes when the account holds exactly what the transfer takes', () => {
    expect(() =>
      assertHoldsUsdc([xlm('5'), usdc('10.0000000')], ADDRESS, 100_000_000n),
    ).not.toThrow();
  });

  it('refuses an account with no trustline to Circle’s USDC', () => {
    const fake = { ...usdc('500'), asset_issuer: ADDRESS } as BalanceEntry;
    expect(
      refusal(() => assertHoldsUsdc([xlm('5'), fake], ADDRESS, 1n)),
    ).toMatchObject({
      code: ApiErrorCode.TrustlineMissing,
      message: expect.stringContaining(`USDC:${USDC_ISSUER}`),
    });
  });

  it('refuses too little USDC, net of what open offers hold', () => {
    expect(
      refusal(() => assertHoldsUsdc([usdc('10', '4')], ADDRESS, 100_000_000n)),
    ).toEqual({
      code: ApiErrorCode.InsufficientBalance,
      message:
        `Account ${ADDRESS} can send 6 USDC (4 of its 10 are held by its ` +
        'open offers), but this transfer takes 10.',
    });
    expect(
      refusal(() => assertHoldsUsdc([usdc('9.9999999')], ADDRESS, 100_000_000n))
        .code,
    ).toBe(ApiErrorCode.InsufficientBalance);
  });
});

describe('assertCanPayNetworkFee', () => {
  const account = { subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 };

  it('passes when the XLM covers the reserve and the network fee', () => {
    // Minimum balance with one subentry: 1.5 XLM.
    expect(() =>
      assertCanPayNetworkFee(account, [xlm('1.6')], {
        address: ADDRESS,
        networkFee: 1_000_000n,
      }),
    ).not.toThrow();
  });

  it('refuses when the reserve, offers and fee are more than the balance', () => {
    const { code, message } = refusal(() =>
      assertCanPayNetworkFee(account, [xlm('1.6', '0.05')], {
        address: ADDRESS,
        networkFee: 1_000_000n,
      }),
    );
    expect(code).toBe(ApiErrorCode.InsufficientBalance);
    expect(message).toContain('needs 1.65 XLM');
    expect(message).toContain('0.05 XLM held by its open offers');
    expect(message).toContain('Add at least 0.05 XLM');
  });
});
