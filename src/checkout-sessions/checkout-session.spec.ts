import {
  isSessionId,
  memoOf,
  statusOf,
  termsHash,
  toCheckoutSessionView,
  toPublicCheckoutSessionView,
  type CheckoutSessionRow,
  type CheckoutSessionTerms,
} from '@/checkout-sessions/checkout-session';

const ID = '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10';
const CHECKOUT = 'https://payments.cosmospay.lat';
const now = new Date('2026-12-03T15:00:00.000Z');

const row: CheckoutSessionRow = {
  id: ID,
  consumerId: 'c_1',
  network: 'testnet',
  status: 'open',
  amount: '25.5',
  chain: 'stellar',
  destination: 'GSELLER',
  asset: 'USDC',
  assetIssuer: 'GISSUER',
  description: 'Orden 1234',
  reference: 'order_1234',
  successUrl: 'https://shop.example.com/paid',
  cancelUrl: 'https://shop.example.com/cart',
  localAmount: null,
  localCurrency: null,
  idempotencyKey: 'order_1234',
  requestHash: 'h',
  paymentIntentId: 'pi_1',
  completedMethod: null,
  completedReference: null,
  completedAt: null,
  notifiedAt: null,
  expiresAt: new Date('2026-12-03T16:00:00.000Z'),
  createdAt: now,
  updatedAt: now,
  methods: [],
};

const terms: CheckoutSessionTerms = {
  amount: '25.5',
  chain: 'stellar',
  destination: 'GSELLER',
  assetCode: 'USDC',
  assetIssuer: 'GISSUER',
  description: null,
  reference: 'order_1234',
  successUrl: null,
  cancelUrl: null,
  expiresInMinutes: null,
  localAmount: null,
  localCurrency: null,
};

describe('checkout session rules', () => {
  it('draws one uint64 memo per session, the same every time', () => {
    const memo = memoOf(ID);
    expect(memo).toMatch(/^\d+$/);
    expect(BigInt(memo) < 2n ** 64n).toBe(true);
    expect(memoOf(ID)).toBe(memo);
    expect(memoOf('5a1f0c9e-1b2d-4c3e-8f40-6a7b8c9d0e1f')).not.toBe(memo);
  });

  it('holds a replay to every term', () => {
    expect(termsHash(terms)).toBe(termsHash({ ...terms }));
    for (const change of [
      { amount: '25.51' },
      { destination: 'GOTHER' },
      { reference: null },
      { successUrl: 'https://shop.example.com/x' },
      { expiresInMinutes: 30 },
      { localAmount: '100', localCurrency: 'ARS' },
    ]) {
      expect(termsHash({ ...terms, ...change })).not.toBe(termsHash(terms));
    }
    expect(
      termsHash({ ...terms, localAmount: '100', localCurrency: 'ARS' }),
    ).not.toBe(
      termsHash({ ...terms, localAmount: '100', localCurrency: 'BRL' }),
    );
  });

  it('hashes a session without a local price as it did before the local price existed', () => {
    // The hash a v1.18.0 session stored for these terms: a replay of it must still match.
    const { createHash } =
      jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const before = createHash('sha256')
      .update(
        JSON.stringify([
          '25.5',
          'stellar',
          'GSELLER',
          'USDC',
          'GISSUER',
          null,
          'order_1234',
          null,
          null,
          null,
        ]),
      )
      .digest('hex');
    expect(termsHash(terms)).toBe(before);
  });

  it('reads an open session past its deadline as expired, a completed one as completed', () => {
    expect(statusOf(row, now)).toBe('open');
    expect(statusOf(row, new Date('2026-12-03T16:00:00.000Z'))).toBe('expired');
    expect(statusOf({ ...row, status: 'expired' }, now)).toBe('expired');
    expect(
      statusOf({ ...row, status: 'completed' }, new Date('2027-01-01')),
    ).toBe('completed');
  });

  it('sends the buyer to the crypto method’s page, and hides the key and the consumer', () => {
    const view = toCheckoutSessionView(row, CHECKOUT, now);
    expect(view).toMatchObject({
      id: ID,
      status: 'open',
      url: `${CHECKOUT}/pi_1`,
      methods: [
        { method: 'crypto', url: `${CHECKOUT}/pi_1`, paymentIntentId: 'pi_1' },
      ],
      reference: 'order_1234',
    });
    expect(JSON.stringify(view)).not.toMatch(/c_1|"h"|idempotencyKey/);
    expect(
      toCheckoutSessionView({ ...row, paymentIntentId: null }, CHECKOUT, now),
    ).toMatchObject({
      url: null,
      methods: [],
    });
  });

  it('lists the methods plugins recorded after the crypto one, and leaves out one this release does not serve', () => {
    const view = toCheckoutSessionView(
      {
        ...row,
        methods: [
          { method: 'retired_rail', url: 'https://old.example/1' },
          { method: 'local_wallet', url: 'https://wallet.example/pay/1' },
        ],
      },
      CHECKOUT,
      now,
    );
    expect(view.methods).toEqual([
      { method: 'crypto', url: `${CHECKOUT}/pi_1`, paymentIntentId: 'pi_1' },
      {
        method: 'local_wallet',
        url: 'https://wallet.example/pay/1',
        paymentIntentId: null,
      },
    ]);
    expect(view.url).toBe(`${CHECKOUT}/pi_1`);
  });

  it('shows the buyer’s page no reference, wallet or account', () => {
    const view = toPublicCheckoutSessionView(row, CHECKOUT, now);
    expect(view).toMatchObject({
      id: ID,
      amount: '25.5',
      asset: 'USDC',
      description: 'Orden 1234',
    });
    expect(JSON.stringify(view)).not.toMatch(/order_1234|GSELLER|c_1/);
  });

  it('takes only a uuid as a session id', () => {
    expect(isSessionId(ID)).toBe(true);
    expect(isSessionId('cmh4x2k9a0001l70g8v5q3z2w')).toBe(false);
    expect(isSessionId(`${ID}x`)).toBe(false);
  });
});
