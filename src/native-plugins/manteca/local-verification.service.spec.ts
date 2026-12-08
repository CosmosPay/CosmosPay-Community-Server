import { Logger } from '@nestjs/common';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { PublicRecordTokens } from '@/common/public-record-token';
import { UpstreamStatusError } from '@/common/upstream-http';
import {
  LocalVerificationService,
  type StartVerificationInput,
} from '@/native-plugins/manteca/local-verification.service';
import { VERIFICATION_REFRESH_MS } from '@/native-plugins/manteca/manteca.constants';
import { mantecaDb } from '@/native-plugins/manteca/manteca-memory-db.fake-spec';

const key = (
  username: string,
  environment: 'prod' | 'dev' = 'prod',
  role: GatewayConsumer['role'] = 'user',
): GatewayConsumer => ({
  username,
  credentialId: null,
  environment,
  role,
  permissions: ['onramp:read', 'onramp:write'],
  organizationId: null,
  plan: null,
  planSwapFeeBps: null,
});
const ana = key('cosmos_ana');
const anaSandbox = key('cosmos_ana', 'dev');
const publicKey = key('cosmos_public', 'prod', 'public');

const INPUT: StartVerificationInput = {
  country: 'AR',
  taxId: '20-12345678-6',
  email: 'ana@example.com',
};

const userAnswer = (over: Record<string, unknown> = {}) => ({
  user: {
    numberId: '10001',
    status: 'ONBOARDING',
    updatedAt: '2026-12-03T12:00:00.000Z',
    onboarding: {
      EMAIL_VALIDATION: { required: true, status: 'COMPLETED' },
      IDENTITY_VALIDATION: { required: true, status: 'PENDING' },
    },
    ...over,
  },
});

const refusal = (status: number, word: string) =>
  new UpstreamStatusError(
    'Manteca',
    status,
    null,
    ['internalStatus'],
    `{"internalStatus":"${word}"}`,
  );

function setup() {
  const db = mantecaDb();
  const config = {
    get: jest.fn((path: string) => {
      if (path === 'apisix') return { publicConsumer: 'cosmos_public' };
      if (path === 'stellar') return { network: 'testnet' };
      throw new Error(`no config ${path}`);
    }),
  };
  const consumers = {
    resolveId: jest.fn((c: GatewayConsumer) =>
      Promise.resolve(`c_${c.username}`),
    ),
  };
  const client = {
    isConfigured: jest.fn(() => true),
    createUser: jest.fn((): Promise<Record<string, unknown>> =>
      Promise.resolve(userAnswer()),
    ),
    user: jest.fn((): Promise<Record<string, unknown> | null> =>
      Promise.resolve(null),
    ),
    identityUploadUrl: jest.fn((): Promise<Record<string, unknown>> =>
      Promise.resolve({ url: 'https://storage.example/upload?sig=1' }),
    ),
  };
  const service = new LocalVerificationService(
    config as never,
    db as never,
    consumers as never,
    new PublicRecordTokens(config as never),
    client as never,
  );
  return { db, client, service };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the call to fail');
}

describe('LocalVerificationService', () => {
  let logs: jest.SpyInstance[];
  beforeEach(() => {
    logs = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(),
    );
  });
  afterEach(() => jest.restoreAllMocks());

  describe('start', () => {
    it('creates the person under the row’s id and keeps only the number, status, tasks, country and three digits', async () => {
      const { db, client, service } = setup();

      const view = await service.start(ana, {
        ...INPUT,
        personalData: {
          name: 'Ana',
          surname: 'García',
          sex: 'F',
          work: 'Developer',
          birthDate: '1990-01-31',
          phoneNumber: '+5491123456789',
          nationality: 'Argentina',
          maritalStatus: 'Soltero',
          isPep: false,
          isFep: false,
          isFacta: false,
        },
      });

      const [row] = db.localPaymentsVerification.rows;
      expect(client.createUser).toHaveBeenCalledWith('public', {
        email: 'ana@example.com',
        legalId: '20-12345678-6',
        exchange: 'ARGENTINA',
        externalId: row.id,
        type: 'INDIVIDUAL',
        personalData: expect.objectContaining({ name: 'Ana' }),
      });
      expect(row).toMatchObject({
        consumerId: 'c_cosmos_ana',
        network: 'public',
        country: 'AR',
        taxIdHint: '786',
        providerUserId: '10001',
        status: 'onboarding',
        providerUpdatedAt: new Date('2026-12-03T12:00:00.000Z'),
      });
      expect(JSON.stringify(row)).not.toMatch(/ana@example|12345678|García/);
      expect(view).toMatchObject({
        status: 'onboarding',
        country: 'AR',
        taxIdHint: '786',
        pendingTasks: ['identity_document'],
      });
      const logged = logs
        .flatMap((spy) => spy.mock.calls)
        .map((call) => String(call[0]))
        .join('\n');
      expect(logged).not.toMatch(/ana@example|12345678/);
    });

    it('creates on the sandbox for a sandbox key', async () => {
      const { client, service } = setup();
      await service.start(anaSandbox, INPUT);
      expect(client.createUser).toHaveBeenCalledWith(
        'testnet',
        expect.anything(),
      );
    });

    it('refuses a second verification on the same network', async () => {
      const { client, service } = setup();
      await service.start(ana, INPUT);

      const error = await failure(service.start(ana, INPUT));

      expect(error.code).toBe(ApiErrorCode.VerificationExists);
      expect(error.getStatus()).toBe(409);
      expect(client.createUser).toHaveBeenCalledTimes(1);
    });

    it('adopts the person when the provider says they exist under this row’s own id', async () => {
      const { db, client, service } = setup();
      client.createUser.mockRejectedValueOnce(refusal(409, 'USER_EXISTS'));
      client.user.mockImplementationOnce(() =>
        Promise.resolve({
          numberId: '10001',
          externalId: String(db.localPaymentsVerification.rows[0].id),
          status: 'ACTIVE',
        }),
      );

      const view = await service.start(ana, INPUT);

      expect(view.status).toBe('active');
      expect(db.localPaymentsVerification.rows[0].providerUserId).toBe('10001');
    });

    it('answers identity_in_use and drops the row when the person is another account’s', async () => {
      const { db, client, service } = setup();
      client.createUser.mockRejectedValueOnce(refusal(409, 'PERSON_EXISTS'));
      client.user.mockResolvedValueOnce({
        numberId: '555',
        externalId: 'someone_else',
      });

      const error = await failure(service.start(ana, INPUT));

      expect(error.code).toBe(ApiErrorCode.IdentityInUse);
      expect(db.localPaymentsVerification.rows).toEqual([]);
    });

    it('maps a refusal, drops the row and lets the caller try again', async () => {
      const { db, client, service } = setup();
      client.createUser.mockRejectedValueOnce(refusal(400, 'IS_IN_LISTS'));

      const error = await failure(service.start(ana, INPUT));

      expect(error.code).toBe(ApiErrorCode.IdentityRefused);
      expect(db.localPaymentsVerification.rows).toEqual([]);
      await expect(service.start(ana, INPUT)).resolves.toMatchObject({
        status: 'onboarding',
      });
    });

    it('keeps the row when the provider did not answer, so a retry adopts what it may have created', async () => {
      const { db, client, service } = setup();
      client.createUser.mockRejectedValueOnce(
        ApiError.badGateway(
          ApiErrorCode.ProviderUnavailable,
          'Could not reach the regional payments partner.',
        ),
      );

      await failure(service.start(ana, INPUT));
      expect(db.localPaymentsVerification.rows).toHaveLength(1);
      const id = String(db.localPaymentsVerification.rows[0].id);

      client.createUser.mockRejectedValueOnce(refusal(409, 'USER_EXISTS'));
      client.user.mockResolvedValueOnce({
        numberId: '10001',
        externalId: id,
        status: 'ONBOARDING',
      });
      await service.start(ana, INPUT);

      expect(client.createUser).toHaveBeenLastCalledWith(
        'public',
        expect.objectContaining({ externalId: id }),
      );
      expect(db.localPaymentsVerification.rows).toHaveLength(1);
      expect(db.localPaymentsVerification.rows[0].providerUserId).toBe('10001');
    });

    it('refuses the shared public key before anything is written or sent', async () => {
      const { db, client, service } = setup();

      const error = await failure(service.start(publicKey, INPUT));

      expect(error.code).toBe(ApiErrorCode.AccountRequired);
      expect(error.getStatus()).toBe(403);
      expect(db.localPaymentsVerification.rows).toEqual([]);
      expect(client.createUser).not.toHaveBeenCalled();
    });

    it('answers misconfigured on a network the deployment does not serve', async () => {
      const { client, service } = setup();
      client.isConfigured.mockReturnValue(false);

      const error = await failure(service.start(ana, INPUT));

      expect(error.code).toBe(ApiErrorCode.Misconfigured);
      expect(error.message).not.toMatch(/MANTECA/);
      expect(client.createUser).not.toHaveBeenCalled();
    });
  });

  describe('view', () => {
    it('answers none without a verification', async () => {
      const { service } = setup();
      await expect(service.view(ana)).resolves.toMatchObject({
        status: 'none',
      });
    });

    it('serves a fresh row as it is, and refreshes a stale one from the provider', async () => {
      const { db, client, service } = setup();
      await service.start(ana, INPUT);

      await service.view(ana);
      expect(client.user).not.toHaveBeenCalled();

      db.localPaymentsVerification.rows[0].checkedAt = new Date(
        Date.now() - VERIFICATION_REFRESH_MS - 1,
      );
      client.user.mockResolvedValueOnce({
        numberId: '10001',
        status: 'ACTIVE',
        onboarding: {
          IDENTITY_VALIDATION: { required: true, status: 'COMPLETED' },
        },
      });

      const view = await service.view(ana);

      expect(client.user).toHaveBeenCalledWith('public', '10001');
      expect(view).toMatchObject({ status: 'active', pendingTasks: [] });
    });

    it('serves the row as it stands while the provider cannot be reached', async () => {
      const { db, client, service } = setup();
      await service.start(ana, INPUT);
      db.localPaymentsVerification.rows[0].checkedAt = new Date(0);
      client.user.mockRejectedValueOnce(refusal(503, 'DOWN'));

      await expect(service.view(ana)).resolves.toMatchObject({
        status: 'onboarding',
      });
    });

    it('refuses the shared public key', async () => {
      const { service } = setup();
      expect((await failure(service.view(publicKey))).code).toBe(
        ApiErrorCode.AccountRequired,
      );
    });
  });

  describe('documentUpload', () => {
    it('answers the provider’s one-time link for the side asked', async () => {
      const { client, service } = setup();
      await service.start(ana, INPUT);

      const upload = await service.documentUpload(ana, 'BACK', 'dni-back.png');

      expect(client.identityUploadUrl).toHaveBeenCalledWith('public', {
        userAnyId: '10001',
        side: 'BACK',
        fileName: 'dni-back.png',
      });
      expect(upload).toEqual({
        side: 'BACK',
        method: 'PUT',
        uploadUrl: 'https://storage.example/upload?sig=1',
        expiresInSeconds: 90,
      });
    });

    it('needs a verification started first', async () => {
      const { client, service } = setup();
      const error = await failure(
        service.documentUpload(ana, 'FRONT', 'dni.jpg'),
      );
      expect(error.code).toBe(ApiErrorCode.VerificationRequired);
      expect(client.identityUploadUrl).not.toHaveBeenCalled();
    });

    it('never hands out a link that is not https', async () => {
      const { client, service } = setup();
      await service.start(ana, INPUT);
      client.identityUploadUrl.mockResolvedValueOnce({
        url: 'http://storage.example/upload',
      });

      const error = await failure(
        service.documentUpload(ana, 'FRONT', 'dni.jpg'),
      );

      expect(error.code).toBe(ApiErrorCode.LocalPaymentsUnavailable);
    });
  });

  describe('applyReported', () => {
    it('applies a newer report, keeps what a partial one does not carry, and ignores an older one', async () => {
      const { db, service } = setup();
      await service.start(ana, INPUT);
      const row = db.localPaymentsVerification.rows[0];

      await expect(
        service.applyReported('public', {
          numberId: '10001',
          externalId: null,
          status: 'active',
          tasks: {},
          updatedAt: new Date('2026-12-03T13:00:00.000Z'),
        }),
      ).resolves.toBe(true);
      expect(row.status).toBe('active');
      expect(row.tasks).toEqual({
        EMAIL_VALIDATION: { required: true, status: 'completed' },
        IDENTITY_VALIDATION: { required: true, status: 'pending' },
      });

      await expect(
        service.applyReported('public', {
          numberId: '10001',
          externalId: null,
          status: 'inactive',
          tasks: {},
          updatedAt: new Date('2026-12-03T12:30:00.000Z'),
        }),
      ).resolves.toBe(false);
      expect(row.status).toBe('active');
    });

    it('touches only the delivery’s network, and nothing for an unknown user', async () => {
      const { db, service } = setup();
      await service.start(ana, INPUT);

      for (const [network, numberId] of [
        ['testnet', '10001'],
        ['public', '99999'],
      ] as const) {
        await expect(
          service.applyReported(network, {
            numberId,
            externalId: null,
            status: 'inactive',
            tasks: {},
            updatedAt: null,
          }),
        ).resolves.toBe(false);
      }
      expect(db.localPaymentsVerification.rows[0].status).toBe('onboarding');
    });
  });
});
