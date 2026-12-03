import {
  assertMercadoPagoConfig,
  isMercadoPagoConfigured,
} from '@/native-plugins/mercadopago/mercadopago-config';

const complete = {
  apiUrl: 'https://api.example',
  authUrl: 'https://auth.example/authorization',
  clientId: '123',
  clientSecret: 'app-secret',
  publicBaseUrl: 'https://api.cosmospay.lat',
  tokenEncryptionKey: 'k'.repeat(40),
  webhookSecret: 'whsec',
};

describe('local wallet configuration', () => {
  it('serves only with the application, the public URL and the token key', () => {
    expect(isMercadoPagoConfigured(complete)).toBe(true);
    for (const missing of [
      'clientId',
      'clientSecret',
      'publicBaseUrl',
      'tokenEncryptionKey',
    ] as const) {
      expect(isMercadoPagoConfigured({ ...complete, [missing]: '' })).toBe(
        false,
      );
    }
    expect(assertMercadoPagoConfig({ ...complete, clientId: '' }, [])).toEqual([
      expect.stringContaining('answer 503'),
    ]);
  });

  it('refuses a token key that is another secret, and a public URL that is not https', () => {
    expect(() =>
      assertMercadoPagoConfig(complete, [
        'gateway',
        complete.tokenEncryptionKey,
      ]),
    ).toThrow(/value of its own/);
    expect(() =>
      assertMercadoPagoConfig(
        { ...complete, publicBaseUrl: 'http://api.cosmospay.lat' },
        [],
      ),
    ).toThrow(/https/);
  });

  it('notes a missing webhook secret, and nothing else when complete', () => {
    expect(assertMercadoPagoConfig(complete, ['gateway'])).toEqual([]);
    expect(
      assertMercadoPagoConfig({ ...complete, webhookSecret: '' }, []),
    ).toEqual([expect.stringContaining('hints only')]);
  });
});
