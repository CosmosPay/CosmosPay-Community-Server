import { Logger } from '@nestjs/common';
import { UpstreamStatusError } from '@/common/upstream-http';
import { MercadoPagoClient } from '@/native-plugins/mercadopago/mercadopago.client';

const APP = {
  apiUrl: 'https://api.example',
  clientId: '123',
  clientSecret: 'app-secret',
};

function setup(answer: { status?: number; body: unknown }) {
  const fetchMock = jest.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status ?? 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock as never);
  const config = { get: jest.fn(() => APP) };
  return { fetchMock, client: new MercadoPagoClient(config as never) };
}

const sent = (fetchMock: jest.Mock) => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return {
    url,
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: init.body
      ? (JSON.parse(init.body as string) as Record<string, unknown>)
      : null,
  };
};

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('local wallet partner client', () => {
  it('trades a code with the application’s credentials, the PKCE verifier and, on the test network, test_token', async () => {
    const { fetchMock, client } = setup({ body: { access_token: 'a' } });
    await client.exchangeCode({
      code: 'TG-code',
      redirectUri:
        'https://api.cosmospay.lat/v1/payment-links/local-wallet/callback',
      codeVerifier: 'verifier',
      test: true,
    });
    expect(sent(fetchMock)).toMatchObject({
      url: 'https://api.example/oauth/token',
      method: 'POST',
      body: {
        client_id: '123',
        client_secret: 'app-secret',
        grant_type: 'authorization_code',
        code: 'TG-code',
        code_verifier: 'verifier',
        test_token: 'true',
      },
    });
    expect(sent(fetchMock).headers).not.toHaveProperty('authorization');
  });

  it('creates a checkout with the merchant’s token and the session’s idempotency key', async () => {
    const { fetchMock, client } = setup({ body: { id: 'pref_1' } });
    await client.createPreference(
      'TEST-access',
      { items: [] },
      'checkout-session:1',
    );
    expect(sent(fetchMock)).toMatchObject({
      url: 'https://api.example/checkout/preferences',
      method: 'POST',
      headers: {
        authorization: 'Bearer TEST-access',
        'x-idempotency-key': 'checkout-session:1',
      },
    });
  });

  it('searches one session’s payments, newest first', async () => {
    const { fetchMock, client } = setup({ body: { results: [{ id: 1 }] } });
    expect(await client.paymentsFor('TEST-access', 'sess-1')).toEqual([
      { id: 1 },
    ]);
    const url = new URL(sent(fetchMock).url);
    expect(url.pathname).toBe('/v1/payments/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      external_reference: 'sess-1',
      sort: 'date_created',
      criteria: 'desc',
      limit: '30',
    });
  });

  it('logs a refusal by key names only and hands it back to map', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const { client } = setup({
      status: 400,
      body: { error: 'invalid_grant', message: 'code TG-secret-code expired' },
    });
    await expect(
      client.refresh({ refreshToken: 'TG-secret', test: false }),
    ).rejects.toBeInstanceOf(UpstreamStatusError);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/TG-secret/);
  });
});
