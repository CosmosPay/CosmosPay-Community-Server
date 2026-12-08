import { Logger } from '@nestjs/common';
import { ApiErrorCode } from '@/common/errors/api-error';
import { UpstreamStatusError } from '@/common/upstream-http';
import type { MantecaEnvironmentConfig } from '@/config/configuration';
import { MantecaClient } from '@/native-plugins/manteca/manteca.client';

const SANDBOX: MantecaEnvironmentConfig = {
  apiUrl: 'https://sandbox.manteca.example',
  apiKey: 'the-sandbox-key',
  webhookSecret: 'w'.repeat(40),
};

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

function setup(sandbox: Partial<MantecaEnvironmentConfig> = {}) {
  const config = {
    get: jest.fn(() => ({
      environments: {
        public: {
          ...SANDBOX,
          apiUrl: 'https://api.manteca.example',
          apiKey: '',
        },
        testnet: { ...SANDBOX, ...sandbox },
      },
    })),
  };
  const client = new MantecaClient(config as never);
  const calls: {
    url: string;
    method: string;
    key?: string;
    body?: unknown;
  }[] = [];
  const answers: Response[] = [];
  jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url: input instanceof Request ? input.url : String(input),
      method: init?.method ?? 'GET',
      key: headers['md-api-key'],
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return Promise.resolve(
      answers.shift() ?? new Response(JSON.stringify({}), { status: 200 }),
    );
  });
  const reply = (status: number, body: unknown) =>
    answers.push(new Response(JSON.stringify(body), { status }));
  return { client, calls, reply };
}

describe('MantecaClient', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('creates a person on the network’s environment, with the key in md-api-key', async () => {
    const { client, calls, reply } = setup();
    reply(201, { user: { numberId: '10001' } });

    const answer = await client.createUser('testnet', {
      email: 'ana@example.com',
      legalId: '20123456786',
      exchange: 'ARGENTINA',
      externalId: 'ver_1',
      type: 'INDIVIDUAL',
    });

    expect(answer).toEqual({ user: { numberId: '10001' } });
    expect(calls).toEqual([
      {
        url: 'https://sandbox.manteca.example/crypto/v2/onboarding-actions/initial',
        method: 'POST',
        key: 'the-sandbox-key',
        body: {
          email: 'ana@example.com',
          legalId: '20123456786',
          exchange: 'ARGENTINA',
          externalId: 'ver_1',
          type: 'INDIVIDUAL',
        },
      },
    ]);
  });

  it('reads a person by any id, and answers null when the provider knows none', async () => {
    const { client, calls, reply } = setup();
    reply(200, { numberId: '10001' });
    reply(404, { internalStatus: 'USER_NF' });

    await expect(client.user('testnet', 'ver/1')).resolves.toEqual({
      numberId: '10001',
    });
    await expect(client.user('testnet', 'ver_2')).resolves.toBeNull();
    expect(calls[0].url).toBe(
      'https://sandbox.manteca.example/crypto/v2/users/ver%2F1',
    );
  });

  it('asks for an upload link for one side of the document', async () => {
    const { client, calls, reply } = setup();
    reply(200, { url: 'https://storage.example/u' });

    await client.identityUploadUrl('testnet', {
      userAnyId: '10001',
      side: 'FRONT',
      fileName: 'dni.jpg',
    });

    expect(calls[0]).toMatchObject({
      url: 'https://sandbox.manteca.example/crypto/v2/onboarding-actions/upload-identity-image',
      method: 'POST',
      body: { userAnyId: '10001', side: 'FRONT', fileName: 'dni.jpg' },
    });
  });

  it('prices a pair with the person’s fees, and answers null for a pair it does not price', async () => {
    const { client, calls, reply } = setup();
    reply(200, { ticker: 'USDC_ARS', buy: '1200' });
    reply(404, { message: 'Price not found.' });

    await expect(client.price('testnet', 'USDC_ARS', '10001')).resolves.toEqual(
      { ticker: 'USDC_ARS', buy: '1200' },
    );
    await expect(client.price('testnet', 'XYZ_ARS', null)).resolves.toBeNull();
    expect(calls.map((call) => call.url)).toEqual([
      'https://sandbox.manteca.example/crypto/v2/prices/direct/USDC_ARS?userAnyId=10001',
      'https://sandbox.manteca.example/crypto/v2/prices/direct/XYZ_ARS',
    ]);
  });

  it('opens purchases and sales as synthetics, and reads one back by any id', async () => {
    const { client, calls, reply } = setup();
    const body = {
      userAnyId: '10001',
      externalId: 'ramp_1',
      asset: 'USDC',
      against: 'ARS',
      againstAmount: '15000',
      destination: { address: 'addr', network: 'SOLANA' },
    };
    reply(201, { id: 'syn_1' });
    reply(201, { id: 'syn_2' });
    reply(200, { id: 'syn_1' });
    reply(404, { internalStatus: 'SYNTHETIC_NF' });

    await client.rampOn('testnet', body);
    await client.rampOff('testnet', body);
    await expect(client.synthetic('testnet', 'ramp_1')).resolves.toEqual({
      id: 'syn_1',
    });
    await expect(client.synthetic('testnet', 'nope')).resolves.toBeNull();
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'POST https://sandbox.manteca.example/crypto/v2/synthetics/ramp-on',
      'POST https://sandbox.manteca.example/crypto/v2/synthetics/ramp-off',
      'GET https://sandbox.manteca.example/crypto/v2/synthetics/ramp_1',
      'GET https://sandbox.manteca.example/crypto/v2/synthetics/nope',
    ]);
    expect(calls[0].body).toEqual(body);
  });

  it('opens a local account and reads one, a missing one as null', async () => {
    const { client, calls, reply } = setup();
    reply(200, { id: 'va_1', status: 'PENDING' });
    reply(200, { address: '0000003100098765432100' });
    reply(404, { internalStatus: 'ACCOUNT_NF' });

    await client.assignAccount('testnet', {
      userAnyId: '10001',
      asset: 'ARS',
      externalId: 'acc_1',
    });
    await expect(client.account('testnet', 'acc_1')).resolves.toEqual({
      address: '0000003100098765432100',
    });
    await expect(client.account('testnet', 'acc 2')).resolves.toBeNull();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'POST https://sandbox.manteca.example/wallet/v1/user-actions/assign-virtual-account',
      'GET https://sandbox.manteca.example/wallet/v1/accounts/acc_1',
      'GET https://sandbox.manteca.example/wallet/v1/accounts/acc%202',
    ]);
    expect(calls[0].body).toEqual({
      userAnyId: '10001',
      asset: 'ARS',
      externalId: 'acc_1',
    });
  });

  it('locks a QR payment and pays the lock', async () => {
    const { client, calls, reply } = setup();
    reply(201, { code: 'lock-1' });
    reply(206, { code: '', paymentAssetAmount: '0' });
    reply(201, { id: 'syn_qr' });

    await expect(
      client.paymentLock('testnet', {
        userAnyId: '10001',
        paymentDestination: 'qr3',
        against: 'USDT',
      }),
    ).resolves.toEqual({ code: 'lock-1' });
    await expect(
      client.paymentLock('testnet', {
        userAnyId: '10001',
        paymentDestination: 'qr3manualamount',
        against: 'USDT',
      }),
    ).resolves.toEqual({ code: '', paymentAssetAmount: '0' });
    await client.qrPayment('testnet', { qrCode: 'lock-1', externalId: 'qr_1' });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'POST https://sandbox.manteca.example/crypto/v2/payment-locks',
      'POST https://sandbox.manteca.example/crypto/v2/payment-locks',
      'POST https://sandbox.manteca.example/crypto/v2/synthetics/qr-payment',
    ]);
    expect(calls[2].body).toEqual({ qrCode: 'lock-1', externalId: 'qr_1' });
  });

  it('throws a refusal for the caller to map, logging its key names and never its text', async () => {
    const { client, reply } = setup();
    reply(409, {
      status: 409,
      internalStatus: 'USER_EXISTS',
      message: 'legalId 20123456786 already exists',
    });

    const error = await failure(
      client.createUser('testnet', {
        email: 'ana@example.com',
        legalId: '20123456786',
        exchange: 'ARGENTINA',
        externalId: 'ver_1',
        type: 'INDIVIDUAL',
      }),
    );

    expect(error).toBeInstanceOf(UpstreamStatusError);
    expect((error as UpstreamStatusError).status).toBe(409);
    expect((error as UpstreamStatusError).mentions('USER_EXISTS')).toBe(true);
    expect((error as Error).message).not.toContain('20123456786');
    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('status, internalStatus, message');
    expect(logged).not.toContain('20123456786');
  });

  it('refuses an incomplete environment as misconfigured before any call', async () => {
    const { client, calls } = setup({ webhookSecret: '' });

    expect(client.isConfigured('testnet')).toBe(false);
    expect(client.isConfigured('public')).toBe(false);
    const error = (await failure(client.user('testnet', '1'))) as {
      code: string;
      message: string;
    };
    expect(error.code).toBe(ApiErrorCode.Misconfigured);
    expect(error.message).not.toMatch(/MANTECA/);
    expect(calls).toEqual([]);
  });
});
