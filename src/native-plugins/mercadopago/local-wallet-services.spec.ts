import { Logger } from '@nestjs/common';
import { CheckoutMethods } from '@/checkout-sessions/checkout-methods';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { openJson } from '@/common/sealed-box';
import { LocalWalletCheckoutsService } from '@/native-plugins/mercadopago/local-wallet-checkouts.service';
import { LocalWalletConnectionsService } from '@/native-plugins/mercadopago/local-wallet-connections.service';
import { LocalWalletTokens } from '@/native-plugins/mercadopago/local-wallet-tokens.service';
import { LOCAL_WALLET_TOKEN_PURPOSE } from '@/native-plugins/mercadopago/mercadopago.constants';
import { mercadoPagoDb } from '@/native-plugins/mercadopago/mercadopago-memory-db.fake-spec';

const KEY = 'k'.repeat(48);
const SESSION = '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10';
const APP = {
  apiUrl: 'https://api.example',
  authUrl: 'https://auth.example/authorization',
  clientId: '123',
  clientSecret: 'app-secret',
  publicBaseUrl: 'https://api.cosmospay.lat',
  tokenEncryptionKey: KEY,
  webhookSecret: '',
};

const key = (environment: 'dev' | 'prod' = 'dev'): GatewayConsumer => ({
  username: 'cosmos_ana',
  credentialId: null,
  environment,
  role: 'user',
  permissions: ['payments:read', 'payments:write'],
  organizationId: null,
  plan: null,
  planSwapFeeBps: 50,
});

function setup(app: Partial<typeof APP> = {}) {
  const db = mercadoPagoDb();
  const settings = { ...APP, ...app };
  const config = {
    get: jest.fn((path: string) => {
      if (path === 'mercadoPago') return settings;
      if (path === 'apisix') return { publicConsumer: 'cosmos_public' };
      if (path === 'stellar') return { network: 'testnet' };
      if (path === 'nodeEnv') return 'test';
      throw new Error(`no config ${path}`);
    }),
  };
  const client = {
    exchangeCode: jest.fn(() =>
      Promise.resolve({
        access_token: 'TEST-access',
        refresh_token: 'TG-refresh',
        expires_in: 15_552_000,
        user_id: 241983636,
        live_mode: false,
      }),
    ),
    refresh: jest.fn(() =>
      Promise.resolve({
        access_token: 'TEST-access-2',
        refresh_token: 'TG-refresh-2',
        expires_in: 15_552_000,
        user_id: 241983636,
      }),
    ),
    account: jest.fn(() => Promise.resolve({ id: 241983636, site_id: 'MLA' })),
    createPreference: jest.fn(() =>
      Promise.resolve({
        id: 'pref_1',
        init_point: 'https://partner.example/checkout?pref=pref_1',
        sandbox_init_point:
          'https://sandbox.partner.example/checkout?pref=pref_1',
      }),
    ),
    updatePreference: jest.fn(() => Promise.resolve({ id: 'pref_1' })),
    paymentsFor: jest.fn((): Promise<unknown[]> => Promise.resolve([])),
  };
  const consumers = {
    resolveId: jest.fn((c: GatewayConsumer) =>
      Promise.resolve(`c_${c.username}`),
    ),
  };
  const sessions = {
    completeByMethod: jest.fn(() => Promise.resolve(true)),
    completionOf: jest.fn(() =>
      Promise.resolve<{
        status: string;
        completedMethod: string | null;
        completedReference: string | null;
      } | null>(null),
    ),
  };
  const methods = new CheckoutMethods();
  methods.registerLedger(sessions);
  const tokens = new LocalWalletTokens(
    config as never,
    db as never,
    client as never,
  );
  const checkouts = new LocalWalletCheckoutsService(
    config as never,
    db as never,
    client as never,
    tokens,
    methods,
  );
  checkouts.onModuleInit();
  const connections = new LocalWalletConnectionsService(
    config as never,
    db as never,
    consumers as never,
    client as never,
    tokens,
    checkouts,
  );
  const connect = async (network: 'testnet' | 'public' = 'testnet') => {
    await db.mercadoPagoConnection.create({
      data: {
        consumerId: 'c_cosmos_ana',
        network,
        accountId: '241983636',
        siteId: 'MLA',
        currency: 'ARS',
        liveMode: network === 'public',
        ...tokens.stored({
          access_token: 'TEST-access',
          refresh_token: 'TG-refresh',
          expires_in: 15_552_000,
          user_id: 241983636,
        }),
      },
    });
  };
  return {
    db,
    client,
    sessions,
    methods,
    tokens,
    checkouts,
    connections,
    connect,
  };
}

const OFFER = {
  id: SESSION,
  consumerId: 'c_cosmos_ana',
  network: 'testnet' as const,
  localAmount: '25500.00',
  localCurrency: 'ARS' as const,
  description: 'Orden 1234',
  successUrl: 'https://shop.example/paid',
  cancelUrl: null,
  expiresAt: new Date(Date.now() + 30 * 60 * 1000),
};

const PAID = {
  id: 1234567890,
  status: 'approved',
  external_reference: SESSION,
  transaction_amount: 25500,
  currency_id: 'ARS',
  collector_id: 241983636,
  live_mode: false,
  date_approved: '2026-12-04T12:01:00.000-03:00',
};

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the call to fail');
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('local wallet connections', () => {
  it('answers the partner’s page for a one-time state bound to the merchant, network and return page', async () => {
    const { db, connections } = setup();
    const answer = await connections.connect(
      key(),
      'https://shop.example/settings',
    );
    const url = new URL(answer.authorizationUrl);
    const state = url.searchParams.get('state')!;
    expect(state).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.cosmospay.lat/v1/payment-links/local-wallet/callback',
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(db.mercadoPagoOAuthState.rows[0]).toMatchObject({
      id: state,
      consumerId: 'c_cosmos_ana',
      network: 'testnet',
      returnUrl: 'https://shop.example/settings',
    });
    // The verifier is kept sealed, never in the clear or in the URL.
    const sealed = db.mercadoPagoOAuthState.rows[0]
      .codeVerifierSealed as string;
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(answer.authorizationUrl).not.toContain(sealed);
  });

  it('connects the account once: tokens sealed, the state spent, the merchant sent back', async () => {
    const { db, client, connections } = setup();
    const { authorizationUrl } = await connections.connect(
      key(),
      'https://shop.example/settings',
    );
    const state = new URL(authorizationUrl).searchParams.get('state')!;

    const back = await connections.callback({
      state,
      code: 'TG-code',
      error: undefined,
    });
    expect(back).toBe('https://shop.example/settings?local_wallet=connected');
    expect(client.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'TG-code', test: true }),
    );
    const row = db.mercadoPagoConnection.rows[0];
    expect(row).toMatchObject({
      consumerId: 'c_cosmos_ana',
      network: 'testnet',
      accountId: '241983636',
      siteId: 'MLA',
      currency: 'ARS',
      liveMode: false,
    });
    expect(JSON.stringify(row)).not.toMatch(/TEST-access|TG-refresh/);
    expect(
      openJson<string>(
        row.accessTokenSealed as string,
        KEY,
        LOCAL_WALLET_TOKEN_PURPOSE,
      ),
    ).toBe('TEST-access');

    // A state works once.
    expect(
      (
        await failure(
          connections.callback({ state, code: 'TG-code', error: undefined }),
        )
      ).code,
    ).toBe(ApiErrorCode.ValidationFailed);
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown or expired state before calling the partner', async () => {
    const { db, client, connections } = setup();
    expect(
      (
        await failure(
          connections.callback({ state: 'nope', code: 'c', error: undefined }),
        )
      ).code,
    ).toBe(ApiErrorCode.ValidationFailed);
    const { authorizationUrl } = await connections.connect(
      key(),
      'https://shop.example/s',
    );
    db.mercadoPagoOAuthState.rows[0].expiresAt = new Date(Date.now() - 1);
    const state = new URL(authorizationUrl).searchParams.get('state')!;
    expect(
      (
        await failure(
          connections.callback({ state, code: 'c', error: undefined }),
        )
      ).code,
    ).toBe(ApiErrorCode.ValidationFailed);
    expect(client.exchangeCode).not.toHaveBeenCalled();
  });

  it('sends the merchant back with the reason it did not connect', async () => {
    const attempt = async (
      prepare: (s: ReturnType<typeof setup>) => void,
      environment: 'dev' | 'prod' = 'dev',
      callback: { code?: string; error?: string } = { code: 'c' },
    ) => {
      const s = setup();
      prepare(s);
      const { authorizationUrl } = await s.connections.connect(
        key(environment),
        'https://shop.example/s',
      );
      const state = new URL(authorizationUrl).searchParams.get('state')!;
      const back = await s.connections.callback({
        state,
        code: callback.code,
        error: callback.error,
      });
      expect(s.db.mercadoPagoConnection.rows).toEqual([]);
      return new URL(back).searchParams.get('reason');
    };
    expect(
      await attempt(() => undefined, 'dev', { error: 'access_denied' }),
    ).toBe('denied');
    expect(
      await attempt((s) =>
        s.client.exchangeCode.mockRejectedValueOnce(new Error('400')),
      ),
    ).toBe('exchange_failed');
    expect(
      await attempt((s) =>
        s.client.account.mockResolvedValueOnce({ id: 1, site_id: 'MLV' }),
      ),
    ).toBe('unsupported_country');
    // A test account on mainnet, a live one on the test network.
    expect(await attempt(() => undefined, 'prod')).toBe('test_account');
    expect(
      await attempt((s) =>
        s.client.exchangeCode.mockResolvedValueOnce({
          access_token: 'APP_USR-x',
          refresh_token: 'TG-x',
          expires_in: 1,
          user_id: 1,
          live_mode: true,
        }),
      ),
    ).toBe('live_account');
  });

  it('reads the connection without a token, and disconnects it after ending its open checkouts', async () => {
    const { db, client, connections, checkouts, connect } = setup();
    expect((await connections.status(key())).connected).toBe(false);
    await connect();
    const status = await connections.status(key());
    expect(status).toMatchObject({
      connected: true,
      accountId: '241983636',
      currency: 'ARS',
      liveMode: false,
    });
    expect(JSON.stringify(status)).not.toMatch(/access|refresh|Sealed/);
    // Another network's key sees no connection.
    expect((await connections.status(key('prod'))).connected).toBe(false);

    await checkouts.offer(OFFER, key());
    expect((await connections.disconnect(key())).connected).toBe(false);
    expect(client.updatePreference).toHaveBeenCalledWith(
      'TEST-access',
      'pref_1',
      expect.objectContaining({ expires: true }),
    );
    expect(db.mercadoPagoCheckout.rows[0].status).toBe('withdrawn');
    expect(db.mercadoPagoConnection.rows).toEqual([]);
  });

  it('answers 503 misconfigured when the application is not set', async () => {
    const { connections } = setup({ clientId: '' });
    expect(
      (await failure(connections.connect(key(), 'https://shop.example/s')))
        .code,
    ).toBe(ApiErrorCode.Misconfigured);
  });
});

describe('local wallet checkouts', () => {
  it('registers as the local_wallet method', () => {
    const { methods } = setup();
    expect(methods.registered().map((p) => p.method)).toEqual(['local_wallet']);
  });

  it('is not offered without a local price, a connected account, or in another currency', async () => {
    const { checkouts, client, connect } = setup();
    expect(await checkouts.offer(OFFER, key())).toBeNull();
    await connect();
    expect(
      await checkouts.offer(
        { ...OFFER, localAmount: null, localCurrency: null },
        key(),
      ),
    ).toBeNull();
    expect(
      await checkouts.offer(
        { ...OFFER, localCurrency: 'BRL', localAmount: '10.00' },
        key(),
      ),
    ).toBeNull();
    expect(
      await checkouts.offer({ ...OFFER, network: 'public' }, key('prod')),
    ).toBeNull();
    expect(client.createPreference).not.toHaveBeenCalled();
  });

  it('creates the partner’s checkout with the merchant’s token, the plan commission and the session as reference', async () => {
    const { db, checkouts, client, connect } = setup();
    await connect();
    const offer = await checkouts.offer(OFFER, key());
    // The test network pays on the partner's sandbox page.
    expect(offer).toEqual({
      url: 'https://sandbox.partner.example/checkout?pref=pref_1',
    });
    const [token, body, idempotency] = client.createPreference.mock
      .calls[0] as unknown as [string, Record<string, unknown>, string];
    expect(token).toBe('TEST-access');
    expect(idempotency).toBe(`checkout-session:${SESSION}`);
    expect(body).toMatchObject({
      external_reference: SESSION,
      marketplace_fee: 127.5,
      notification_url: `https://api.cosmospay.lat/v1/payment-links/checkout-sessions/${SESSION}/local-wallet/notifications`,
      binary_mode: true,
    });
    expect(db.mercadoPagoCheckout.rows[0]).toMatchObject({
      sessionId: SESSION,
      accountId: '241983636',
      preferenceId: 'pref_1',
      amount: '25500.00',
      currency: 'ARS',
      feeAmount: '127.50',
      status: 'open',
    });
    // Asked again (a replay), it answers the same checkout.
    expect(await checkouts.offer(OFFER, key())).toEqual(offer);
    expect(client.createPreference).toHaveBeenCalledTimes(1);
  });

  it('completes the session on the partner’s record of an approved payment, once', async () => {
    const { db, checkouts, client, sessions, connect } = setup();
    await connect();
    await checkouts.offer(OFFER, key());
    client.paymentsFor.mockResolvedValue([
      { ...PAID, id: 1, status: 'rejected' },
      PAID,
    ]);

    await checkouts.check(SESSION);
    expect(client.paymentsFor).toHaveBeenCalledWith('TEST-access', SESSION);
    expect(sessions.completeByMethod).toHaveBeenCalledWith(
      SESSION,
      'local_wallet',
      '1234567890',
    );
    expect(db.mercadoPagoCheckout.rows[0]).toMatchObject({
      status: 'paid',
      paymentId: '1234567890',
    });
    await checkouts.check(SESSION, new Date(Date.now() + 60_000));
    expect(sessions.completeByMethod).toHaveBeenCalledTimes(1);
  });

  it('never completes on a payment that does not pay it', async () => {
    const { db, checkouts, client, sessions, connect } = setup();
    await connect();
    await checkouts.offer(OFFER, key());
    client.paymentsFor.mockResolvedValue([
      { ...PAID, transaction_amount: 1 },
      { ...PAID, collector_id: 999 },
      { ...PAID, external_reference: 'another' },
      { ...PAID, live_mode: true },
    ]);
    await checkouts.check(SESSION);
    expect(sessions.completeByMethod).not.toHaveBeenCalled();
    expect(db.mercadoPagoCheckout.rows[0].status).toBe('open');
  });

  it('spaces its reads of one checkout, whoever asks', async () => {
    const { checkouts, client, connect } = setup();
    await connect();
    await checkouts.offer(OFFER, key());
    const now = new Date();
    await checkouts.check(SESSION, now);
    await checkouts.check(SESSION, new Date(now.getTime() + 1000));
    expect(client.paymentsFor).toHaveBeenCalledTimes(1);
    await checkouts.check(SESSION, new Date(now.getTime() + 20_000));
    expect(client.paymentsFor).toHaveBeenCalledTimes(2);
  });

  it('keeps a payment made after another method completed the session as a duplicate to refund', async () => {
    const { db, checkouts, client, sessions, connect } = setup();
    await connect();
    await checkouts.offer(OFFER, key());
    client.paymentsFor.mockResolvedValue([PAID]);
    sessions.completeByMethod.mockResolvedValueOnce(false);
    sessions.completionOf.mockResolvedValueOnce({
      status: 'completed',
      completedMethod: 'crypto',
      completedReference: null,
    });
    await checkouts.check(SESSION);
    expect(db.mercadoPagoCheckout.rows[0]).toMatchObject({
      status: 'duplicate',
      paymentId: '1234567890',
    });
  });

  it('heals a checkout whose session this payment already completed before a crash', async () => {
    const { db, checkouts, client, sessions, connect } = setup();
    await connect();
    await checkouts.offer(OFFER, key());
    client.paymentsFor.mockResolvedValue([PAID]);
    sessions.completeByMethod.mockResolvedValueOnce(false);
    sessions.completionOf.mockResolvedValueOnce({
      status: 'completed',
      completedMethod: 'local_wallet',
      completedReference: '1234567890',
    });
    await checkouts.check(SESSION);
    expect(db.mercadoPagoCheckout.rows[0].status).toBe('paid');
  });

  it('takes a notification as a reason to read, and refuses one whose signature does not verify', async () => {
    const s = setup({ webhookSecret: 'whsec' });
    await s.connect();
    await s.checkouts.offer(OFFER, key());
    expect(
      await s.checkouts.notify({
        sessionId: SESSION,
        signature: undefined,
        requestId: undefined,
        dataId: '1234567890',
      }),
    ).toEqual({ received: true });
    expect(s.client.paymentsFor).toHaveBeenCalledTimes(1);

    const refused = await failure(
      s.checkouts.notify({
        sessionId: SESSION,
        signature: `ts=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
        requestId: 'r',
        dataId: '1',
      }),
    );
    expect(refused.getStatus()).toBe(401);
    expect(refused.code).toBe(ApiErrorCode.WebhookSignatureInvalid);
    // A notification for a session with no checkout answers the same, reading nothing.
    expect(
      await s.checkouts.notify({
        sessionId: '5a1f0c9e-1b2d-4c3e-8f40-6a7b8c9d0e1f',
        signature: undefined,
        requestId: undefined,
        dataId: '1',
      }),
    ).toEqual({ received: true });
    expect(s.client.paymentsFor).toHaveBeenCalledTimes(1);
  });

  it('withdraws an open checkout at the partner, once', async () => {
    const { db, checkouts, client, connect } = setup();
    await connect();
    await checkouts.offer(OFFER, key());
    await checkouts.withdraw(SESSION);
    await checkouts.withdraw(SESSION);
    expect(client.updatePreference).toHaveBeenCalledTimes(1);
    expect(db.mercadoPagoCheckout.rows[0].status).toBe('withdrawn');
  });

  it('polls open checkouts and recently withdrawn ones, not paid or long-withdrawn ones', async () => {
    const { db, checkouts, client, connect } = setup();
    await connect();
    for (const [i, status, updatedAt] of [
      [1, 'open', new Date()],
      [2, 'withdrawn', new Date()],
      [3, 'withdrawn', new Date(Date.now() - 60 * 60 * 1000)],
      [4, 'paid', new Date()],
    ] as const) {
      db.mercadoPagoCheckout.rows.push({
        id: `co_${i}`,
        sessionId: `00000000-0000-4000-8000-00000000000${i}`,
        connectionId: db.mercadoPagoConnection.rows[0].id,
        accountId: '241983636',
        network: 'testnet',
        preferenceId: `pref_${i}`,
        checkoutUrl: 'https://p',
        amount: '1.00',
        currency: 'ARS',
        status,
        paymentId: null,
        lastCheckedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        updatedAt,
      });
    }
    await checkouts.poll();
    expect(
      client.paymentsFor.mock.calls.map((call) => (call as unknown[])[1]),
    ).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ]);
  });
});

describe('local wallet tokens', () => {
  it('refreshes an expired token before using it, and the ones about to expire', async () => {
    const { db, tokens, client, connect } = setup();
    await connect();
    const row = db.mercadoPagoConnection.rows[0];
    row.expiresAt = new Date(Date.now() - 1000);
    const connection = (await db.mercadoPagoConnection.findUnique({
      where: { id: row.id },
    }))!;
    expect(await tokens.accessTokenOf(connection as never)).toBe(
      'TEST-access-2',
    );
    expect(client.refresh).toHaveBeenCalledWith({
      refreshToken: 'TG-refresh',
      test: true,
    });

    row.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await tokens.refreshDue();
    expect(client.refresh).toHaveBeenCalledTimes(2);
    expect((row.expiresAt as Date).getTime()).toBeGreaterThan(
      Date.now() + 100 * 24 * 60 * 60 * 1000,
    );
  });

  it('never opens a token under another key', async () => {
    const { db, connect } = setup();
    await connect();
    const other = setup({ tokenEncryptionKey: 'x'.repeat(48) });
    const connection = db.mercadoPagoConnection.rows[0];
    await expect(
      other.tokens.accessTokenOf(connection as never),
    ).rejects.toThrow(/does not open/);
  });
});
