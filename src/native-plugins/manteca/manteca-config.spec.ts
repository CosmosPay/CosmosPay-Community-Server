import type { AppConfig } from '@/config/configuration';
import {
  assertMantecaConfigConsistent,
  isMantecaEnvironmentComplete,
  mantecaNetworks,
  mantecaPrefixOf,
} from '@/native-plugins/manteca/manteca-config';

const SANDBOX_SECRET = 'sandbox-webhook-secret-sandbox-webhook-secret';
const PRODUCTION_SECRET = 'production-webhook-secret-production-secret';

function settings(
  production: Partial<AppConfig['manteca']['environments']['public']> = {},
  sandbox: Partial<AppConfig['manteca']['environments']['testnet']> = {},
): AppConfig['manteca'] {
  return {
    environments: {
      public: {
        apiUrl: 'https://api.manteca.example',
        apiKey: 'production-key',
        webhookSecret: PRODUCTION_SECRET,
        ...production,
      },
      testnet: {
        apiUrl: 'https://sandbox.manteca.example',
        apiKey: 'sandbox-key',
        webhookSecret: SANDBOX_SECRET,
        ...sandbox,
      },
    },
  };
}

describe('manteca configuration', () => {
  it('needs both the API key and the webhook secret for an environment to serve', () => {
    const { public: production } = settings().environments;
    expect(isMantecaEnvironmentComplete(production)).toBe(true);
    expect(isMantecaEnvironmentComplete({ ...production, apiKey: '' })).toBe(
      false,
    );
    expect(
      isMantecaEnvironmentComplete({ ...production, webhookSecret: '' }),
    ).toBe(false);
  });

  it('serves the networks whose environment is complete', () => {
    expect(mantecaNetworks(settings())).toEqual(['public', 'testnet']);
    expect(mantecaNetworks(settings({ apiKey: '' }))).toEqual(['testnet']);
  });

  it('names each network’s variables', () => {
    expect(mantecaPrefixOf('public')).toBe('MANTECA_');
    expect(mantecaPrefixOf('testnet')).toBe('MANTECA_SANDBOX_');
  });

  it('refuses to boot with one webhook secret for both networks', () => {
    expect(() =>
      assertMantecaConfigConsistent(
        settings({}, { webhookSecret: PRODUCTION_SECRET }),
      ),
    ).toThrow(/MANTECA_WEBHOOK_SECRET and MANTECA_SANDBOX_WEBHOOK_SECRET/);
  });

  it('refuses to boot with the production key on the sandbox', () => {
    expect(() =>
      assertMantecaConfigConsistent(settings({}, { apiKey: 'production-key' })),
    ).toThrow(/MANTECA_API_KEY and MANTECA_SANDBOX_API_KEY/);
  });

  it('notes an environment that is half set, and a plugin with no network', () => {
    expect(assertMantecaConfigConsistent(settings())).toEqual([]);
    expect(
      assertMantecaConfigConsistent(settings({ webhookSecret: '' })),
    ).toEqual([
      'MANTECA_API_KEY and WEBHOOK_SECRET are not both set: no local payments on public.',
    ]);
    const none = assertMantecaConfigConsistent(
      settings(
        { apiKey: '', webhookSecret: '' },
        { apiKey: '', webhookSecret: '' },
      ),
    );
    expect(none).toEqual([
      'manteca is enabled but no network has its API key and webhook secret: every local payments route answers 503.',
    ]);
  });
});
