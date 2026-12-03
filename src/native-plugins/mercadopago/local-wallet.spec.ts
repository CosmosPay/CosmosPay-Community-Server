import { createHmac } from 'node:crypto';
import {
  authorizationUrl,
  commissionOf,
  currencyOfSite,
  fromMinorUnits,
  notificationSignature,
  notificationUrlOf,
  paymentProblem,
  pkceChallenge,
  preferenceBody,
  readPayment,
  redirectUriOf,
  returnUrlWith,
  toMinorUnits,
  withdrawalBody,
  type CheckoutToPay,
  type PartnerPayment,
} from '@/native-plugins/mercadopago/local-wallet';

const SESSION = '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10';

describe('local wallet rules', () => {
  it('builds the redirect and notification URLs under the keyless prefix', () => {
    expect(redirectUriOf('https://api.cosmospay.lat')).toBe(
      'https://api.cosmospay.lat/v1/payment-links/local-wallet/callback',
    );
    expect(notificationUrlOf('https://api.cosmospay.lat', SESSION)).toBe(
      `https://api.cosmospay.lat/v1/payment-links/checkout-sessions/${SESSION}/local-wallet/notifications`,
    );
  });

  it('asks for the authorization with the state and an S256 challenge, never the verifier', () => {
    const verifier = 'v'.repeat(64);
    const url = new URL(
      authorizationUrl({
        authUrl: 'https://auth.example/authorization',
        clientId: '123',
        redirectUri:
          'https://api.example/v1/payment-links/local-wallet/callback',
        state: 'st',
        codeChallenge: pkceChallenge(verifier),
      }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '123',
      response_type: 'code',
      platform_id: 'mp',
      state: 'st',
      redirect_uri:
        'https://api.example/v1/payment-links/local-wallet/callback',
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
    });
    expect(url.toString()).not.toContain(verifier);
    // RFC 7636's own example.
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('tells the return page how it went, keeping its own query', () => {
    expect(
      returnUrlWith('https://shop.example/settings?tab=pay', 'connected'),
    ).toBe('https://shop.example/settings?tab=pay&local_wallet=connected');
    expect(returnUrlWith('https://shop.example/s', 'error', 'denied')).toBe(
      'https://shop.example/s?local_wallet=error&reason=denied',
    );
  });

  it('maps each served site to its currency, and no other', () => {
    expect(currencyOfSite('MLA')).toBe('ARS');
    expect(currencyOfSite('MLB')).toBe('BRL');
    expect(currencyOfSite('MLV')).toBeNull();
  });

  it('counts in minor units, refusing decimals a currency is not charged in', () => {
    expect(toMinorUnits('25500.5', 'ARS')).toBe(2550050n);
    expect(toMinorUnits('25500', 'CLP')).toBe(25500n);
    expect(toMinorUnits('25500.5', 'CLP')).toBeNull();
    expect(toMinorUnits('1.234', 'ARS')).toBeNull();
    expect(fromMinorUnits(5n, 'ARS')).toBe('0.05');
    expect(fromMinorUnits(2550050n, 'ARS')).toBe('25500.50');
  });

  it('takes the commission at the plan rate, rounded down, never the whole price', () => {
    expect(commissionOf('25500.00', 'ARS', 50)).toBe('127.50');
    expect(commissionOf('99.99', 'ARS', 50)).toBe('0.49');
    expect(commissionOf('1000', 'CLP', 33)).toBe('3');
    expect(commissionOf('100.00', 'ARS', 0)).toBe('0.00');
    expect(commissionOf('100.00', 'ARS', 10_000)).toBe('0.00');
  });

  it('makes one item at the local price, the commission as the marketplace fee, payable until the deadline', () => {
    const body = preferenceBody({
      sessionId: SESSION,
      title: 'Orden 1234',
      amount: '25500.00',
      currency: 'ARS',
      fee: '127.50',
      notificationUrl: 'https://api.example/n',
      successUrl: 'https://shop.example/paid',
      cancelUrl: null,
      expiresAt: new Date('2026-12-04T16:00:00.000Z'),
    });
    expect(body).toEqual({
      items: [
        {
          id: SESSION,
          title: 'Orden 1234',
          quantity: 1,
          unit_price: 25500,
          currency_id: 'ARS',
        },
      ],
      marketplace_fee: 127.5,
      external_reference: SESSION,
      notification_url: 'https://api.example/n',
      back_urls: {
        success: 'https://shop.example/paid',
        pending: 'https://shop.example/paid',
        failure: 'https://shop.example/paid',
      },
      auto_return: 'approved',
      binary_mode: true,
      expires: true,
      expiration_date_to: '2026-12-04T16:00:00.000+00:00',
      metadata: { checkout_session_id: SESSION },
    });
    const bare = preferenceBody({
      sessionId: SESSION,
      title: null,
      amount: '10',
      currency: 'CLP',
      fee: '0',
      notificationUrl: 'https://api.example/n',
      successUrl: null,
      cancelUrl: null,
      expiresAt: new Date('2026-12-04T16:00:00.000Z'),
    });
    expect(bare).not.toHaveProperty('marketplace_fee');
    expect(bare).not.toHaveProperty('back_urls');
    expect((bare.items as { title: string }[])[0].title).toBe('Compra');
    expect(withdrawalBody(new Date('2026-12-04T12:00:00.000Z'))).toEqual({
      expires: true,
      expiration_date_to: '2026-12-04T12:00:00.000+00:00',
    });
  });

  describe('a payment', () => {
    const checkout: CheckoutToPay = {
      sessionId: SESSION,
      accountId: '241983636',
      amount: '25500.00',
      currency: 'ARS',
      live: true,
    };
    const approved = readPayment({
      id: 1234567890,
      status: 'approved',
      external_reference: SESSION,
      transaction_amount: 25500,
      currency_id: 'ARS',
      collector_id: 241983636,
      live_mode: true,
      date_approved: '2026-12-04T12:01:00.000-03:00',
    })!;

    it('is read from the partner’s record, numbers and all', () => {
      expect(approved).toEqual({
        id: '1234567890',
        status: 'approved',
        externalReference: SESSION,
        amount: 25500,
        currency: 'ARS',
        collectorId: '241983636',
        liveMode: true,
        approvedAt: new Date('2026-12-04T15:01:00.000Z'),
      });
      expect(readPayment({ status: 'approved' })).toBeNull();
      expect(readPayment(null)).toBeNull();
      expect(readPayment({ id: 1, collector: { id: 7 } })?.collectorId).toBe(
        '7',
      );
    });

    it('pays the checkout only when approved, for it, into the account, in its currency and price and mode', () => {
      expect(paymentProblem(approved, checkout)).toBeNull();
      const wrong: [Partial<PartnerPayment>, string][] = [
        [{ status: 'pending' }, 'status pending'],
        [{ status: 'rejected' }, 'status rejected'],
        [
          { externalReference: 'another-session' },
          'another external reference',
        ],
        [{ collectorId: '999' }, 'another collector'],
        [{ currency: 'BRL' }, 'currency BRL'],
        [{ amount: 25499.99 }, 'amount 25499.99'],
        [{ amount: 25500.01 }, 'amount 25500.01'],
        [{ amount: null }, 'amount none'],
        [{ liveMode: false }, 'a test payment on mainnet'],
      ];
      for (const [change, problem] of wrong) {
        expect(paymentProblem({ ...approved, ...change }, checkout)).toBe(
          problem,
        );
      }
      expect(
        paymentProblem(
          { ...approved, liveMode: true },
          { ...checkout, live: false },
        ),
      ).toBe('a live payment on the test network');
    });
  });

  describe('a notification’s signature', () => {
    const secret = 'e2e-secret';
    const now = new Date('2026-12-04T12:00:00.000Z');
    const ts = String(Math.floor(now.getTime() / 1000));
    const sign = (manifest: string) =>
      createHmac('sha256', secret).update(manifest).digest('hex');

    it('verifies the partner’s manifest, with an alphanumeric id lowercased', () => {
      const v1 = sign(`id:abc123;request-id:req-1;ts:${ts};`);
      expect(
        notificationSignature({
          header: `ts=${ts},v1=${v1}`,
          requestId: 'req-1',
          dataId: 'ABC123',
          secret,
          now,
        }),
      ).toBe('valid');
    });

    it('refuses a wrong, malformed or stale one, and calls a missing one absent', () => {
      const v1 = sign(`id:1;request-id:req-1;ts:${ts};`);
      const base = { requestId: 'req-1', dataId: '1', secret, now };
      expect(
        notificationSignature({ ...base, header: `ts=${ts},v1=${v1}` }),
      ).toBe('valid');
      expect(
        notificationSignature({
          ...base,
          dataId: '2',
          header: `ts=${ts},v1=${v1}`,
        }),
      ).toBe('invalid');
      expect(notificationSignature({ ...base, header: 'garbage' })).toBe(
        'invalid',
      );
      const old = String(Math.floor(now.getTime() / 1000) - 3600);
      expect(
        notificationSignature({
          ...base,
          header: `ts=${old},v1=${sign(`id:1;request-id:req-1;ts:${old};`)}`,
        }),
      ).toBe('invalid');
      expect(notificationSignature({ ...base, header: undefined })).toBe(
        'absent',
      );
      expect(
        notificationSignature({
          ...base,
          secret: '',
          header: `ts=${ts},v1=${v1}`,
        }),
      ).toBe('absent');
    });
  });
});
