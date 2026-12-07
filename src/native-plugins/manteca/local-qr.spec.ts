import { ApiErrorCode } from '@/common/errors/api-error';
import { UpstreamStatusError } from '@/common/upstream-http';
import { addDecimals } from '@/native-plugins/manteca/local-decimal';
import {
  destinationHash,
  lockDeadline,
  qrRefusal,
  qrStatusOf,
  readLock,
  refundAmount,
  refundSyntheticId,
  toQrPaymentView,
  type QrPaymentRow,
} from '@/native-plugins/manteca/local-qr';

const refusal = (status: number, word: string) =>
  new UpstreamStatusError(
    'Manteca',
    status,
    null,
    ['internalStatus'],
    `{"internalStatus":"${word}","message":"30712345678"}`,
  );

const LOCK = {
  code: 'fa44218d-7b3c-4a1e-bc9f-2d5e8f01c3a7',
  type: 'QR3',
  paymentRecipientName: 'Comercio SRL',
  paymentRecipientLegalId: '30-71234567-8',
  paymentAssetAmount: '15000.00',
  paymentAsset: 'ARS',
  paymentPrice: '1250.50',
  paymentEffectivePrice: '1262.1',
  paymentAgainstAmount: '12.00',
  paymentAgainst: 'USDT',
  expireAt: '2026-12-03T15:04:30.000Z',
};

describe('local QR rules', () => {
  it('reads a lock: the merchant, both sides and the person’s effective price', () => {
    expect(readLock(LOCK)).toEqual({
      code: LOCK.code,
      rail: 'QR3',
      recipientName: 'Comercio SRL',
      recipientIdHint: '678',
      localAmount: '15000',
      localCurrency: 'ARS',
      assetAmount: '12',
      asset: 'USDT',
      price: '1262.1',
      expiresAt: new Date('2026-12-03T15:04:30.000Z'),
    });
  });

  it('reads a partial lock (no amount of its own) as having no code and no amounts', () => {
    const partial = readLock({
      ...LOCK,
      code: '',
      paymentAssetAmount: '0',
      paymentAgainstAmount: '0',
    });
    expect(partial.code).toBeNull();
    expect(partial.localAmount).toBeNull();
    expect(partial.assetAmount).toBeNull();
    expect(partial.recipientName).toBe('Comercio SRL');
  });

  it('holds a lock until the partner’s expiry, or four minutes when it gives none', () => {
    const now = new Date('2026-12-03T15:00:00.000Z');
    expect(lockDeadline(readLock(LOCK), now)).toEqual(
      new Date('2026-12-03T15:04:30.000Z'),
    );
    expect(
      lockDeadline(readLock({ ...LOCK, expireAt: undefined }), now),
    ).toEqual(new Date('2026-12-03T15:04:00.000Z'));
  });

  it('keeps only a hash of the destination, the same for the same text', () => {
    expect(destinationHash(' pix-key ')).toBe(destinationHash('pix-key'));
    expect(destinationHash('pix-key')).toMatch(/^[0-9a-f]{64}$/);
    expect(destinationHash('pix-key')).not.toBe(destinationHash('other'));
  });

  it('tells a destination the partner cannot pay, in its own words', () => {
    for (const word of [
      'PAYMENT_DESTINATION_NOT_FOUND',
      'PAYMENT_DESTINATION_EXPIRED',
      'PAYMENT_MAX_AMOUNT',
      'PAYER_NAME_MISMATCH',
    ]) {
      const error = qrRefusal(refusal(409, word));
      expect(error.code).toBe(ApiErrorCode.PaymentDestinationInvalid);
      expect(error.getStatus()).toBe(400);
      expect(error.message).not.toMatch(/PAYMENT_|PAYER_|30712345678/);
    }
    expect(qrRefusal(refusal(409, 'USER_NOT_VALIDATED')).code).toBe(
      ApiErrorCode.VerificationRequired,
    );
    expect(qrRefusal(refusal(400, 'INVALID_PARAMS')).code).toBe(
      ApiErrorCode.ProviderError,
    );
    expect(qrRefusal(refusal(503, 'DOWN')).code).toBe(
      ApiErrorCode.LocalPaymentsUnavailable,
    );
  });

  it('finds the synthetic and the amount a refund names, wherever it puts them', () => {
    expect(refundSyntheticId({ syntheticId: 's1' })).toBe('s1');
    expect(refundSyntheticId({ synthetic: { id: 's2' } })).toBe('s2');
    expect(refundSyntheticId({ id: 's3' })).toBe('s3');
    expect(refundSyntheticId({})).toBeNull();
    expect(refundAmount({ amount: '2.50' })).toBe('2.5');
    expect(refundAmount({ refundedAmount: 3 })).toBe('3');
    expect(refundAmount({})).toBeNull();
    expect(addDecimals('2.5', '0.25')).toBe('2.75');
  });

  describe('views', () => {
    const now = new Date('2026-12-03T15:00:00.000Z');
    const row: QrPaymentRow = {
      id: 'qr_1',
      consumerId: 'c_1',
      network: 'testnet',
      rail: 'QR3',
      asset: 'USDT',
      fundingNetwork: 'SOLANA',
      recipientName: 'Comercio SRL',
      recipientIdHint: '678',
      localCurrency: 'ARS',
      localAmount: '15000',
      assetAmount: '12',
      price: '1250.5',
      lockCode: 'secret-lock',
      lockExpiresAt: new Date('2026-12-03T15:04:30.000Z'),
      syntheticId: null,
      status: 'previewed',
      depositAddress: null,
      refundedAmount: null,
      errorCodes: [],
      providerUpdatedAt: null,
      checkedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    it('reads a preview past its lock as expired', () => {
      expect(qrStatusOf(row, now)).toBe('previewed');
      expect(qrStatusOf(row, new Date('2026-12-03T15:05:00.000Z'))).toBe(
        'expired',
      );
      expect(qrStatusOf({ ...row, status: 'weird' }, now)).toBe('processing');
    });

    it('shows the merchant and both sides, never the lock code or the consumer', () => {
      const view = toQrPaymentView(row, now);
      expect(view).toMatchObject({
        status: 'previewed',
        recipient: { name: 'Comercio SRL', taxIdHint: '678' },
        localAmount: '15000',
        assetAmount: '12',
        deposit: null,
      });
      expect(JSON.stringify(view)).not.toMatch(/secret-lock|c_1/);
    });

    it('shows where to send the stablecoin while the payment waits for it', () => {
      const view = toQrPaymentView(
        { ...row, status: 'awaiting_deposit', depositAddress: '7xDeposit' },
        now,
      );
      expect(view.deposit).toEqual({
        asset: 'USDT',
        amount: '12',
        address: '7xDeposit',
        network: 'SOLANA',
      });
    });
  });
});
