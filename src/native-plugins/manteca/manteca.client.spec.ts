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
