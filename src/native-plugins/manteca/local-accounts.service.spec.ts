import { Logger } from '@nestjs/common';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { PublicRecordTokens } from '@/common/public-record-token';
import { UpstreamStatusError } from '@/common/upstream-http';
import { LocalAccountsService } from '@/native-plugins/manteca/local-accounts.service';
import { mantecaDb } from '@/native-plugins/manteca/manteca-memory-db.fake-spec';

const key = (
  username: string,
  environment: 'prod' | 'dev' = 'dev',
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
const bruno = key('cosmos_bruno');
const anaProduction = key('cosmos_ana', 'prod');
const publicKey = key('cosmos_public', 'dev', 'public');

const CVU = '0000003100098765432100';

const assigned = (externalId: string, over: Record<string, unknown> = {}) => ({
  id: `va_${externalId}`,
  address: CVU,
  alias: 'ANA.COSMOS.ARS',
  legalId: '20123456789',
  status: 'PENDING',
  bank: 'BANK_TRANSFER',
  currency: 'ARS',
  externalId,
  ...over,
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
  const verifications = {
    operatingUser: jest.fn(() => Promise.resolve('10001')),
  };
  const client = {
    isConfigured: jest.fn(() => true),
    assignAccount: jest.fn(
      (
        _network: string,
        body: { externalId: string },
      ): Promise<Record<string, unknown>> =>
        Promise.resolve(assigned(body.externalId)),
    ),
    account: jest.fn(
      (
        _network: string,
        _id: string,
      ): Promise<Record<string, unknown> | null> => Promise.resolve(null),
    ),
  };
  const service = new LocalAccountsService(
    config as never,
    db as never,
    consumers as never,
    new PublicRecordTokens(config as never),
    verifications as never,
    client as never,
  );
  return { db, client, verifications, service };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the call to fail');
}

describe('LocalAccountsService', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('open', () => {
    it('opens the verified person’s account under its own id, details hidden while pending', async () => {
      const { db, client, service } = setup();

      const view = await service.open(ana, 'ARS');

      expect(client.assignAccount).toHaveBeenCalledWith('testnet', {
        userAnyId: '10001',
        asset: 'ARS',
        externalId: view.id,
      });
      expect(view).toMatchObject({
        currency: 'ARS',
        status: 'pending',
        details: null,
      });
      expect(db.localPaymentsAccount.rows[0]).toMatchObject({
        providerAccountId: `va_${view.id}`,
        address: CVU,
      });
      expect(JSON.stringify(db.localPaymentsAccount.rows)).not.toContain(
        '20123456789',
      );
    });

    it('shows the details at once when the bank confirms it on opening (Brazil)', async () => {
      const { client, service } = setup();
      client.assignAccount.mockImplementationOnce((_n, body) =>
        Promise.resolve(
          assigned(body.externalId, {
            status: 'ACTIVE',
            bank: 'PIX',
            currency: 'BRL',
            address: 'pix-key-1',
            alias: 'pix-key-1',
            qrCode: '00020126580014br.gov.bcb.pix',
          }),
        ),
      );
      const view = await service.open(ana, 'BRL');
      expect(view.details).toEqual({
        rail: 'PIX',
        address: 'pix-key-1',
        alias: 'pix-key-1',
        qrCode: '00020126580014br.gov.bcb.pix',
      });
    });

    it('answers the account held in that currency instead of opening another', async () => {
      const { client, service } = setup();
      const first = await service.open(ana, 'ARS');
      const again = await service.open(ana, 'ARS');
      expect(again.id).toBe(first.id);
      expect(client.assignAccount).toHaveBeenCalledTimes(1);
    });

    it('adopts its own account when an earlier answer was lost', async () => {
      const { db, client, service } = setup();
      client.assignAccount.mockRejectedValueOnce(
        ApiError.badGateway(ApiErrorCode.ProviderUnavailable, 'no answer'),
      );
      await failure(service.open(ana, 'ARS'));
      const id = db.localPaymentsAccount.rows[0].id as string;
      expect(db.localPaymentsAccount.rows[0].providerAccountId).toBeNull();

      client.assignAccount.mockRejectedValueOnce(
        refusal(409, 'BANK_ACCOUNT_EXISTS'),
      );
      client.account.mockImplementation((_n, anyId) =>
        Promise.resolve(
          anyId === id ? assigned(id, { status: 'ACTIVE' }) : null,
        ),
      );
      const view = await service.open(ana, 'ARS');

      expect(view).toMatchObject({ id, status: 'active' });
      expect(db.localPaymentsAccount.rows).toHaveLength(1);
    });

    it('refuses an account opened outside this one, keeping nothing', async () => {
      const { db, client, service } = setup();
      client.assignAccount.mockRejectedValueOnce(
        refusal(409, 'BANK_ACCOUNT_EXISTS'),
      );
      expect((await failure(service.open(ana, 'ARS'))).code).toBe(
        ApiErrorCode.LocalAccountExists,
      );
      expect(db.localPaymentsAccount.rows).toEqual([]);
    });

    it('opens a failed account again under the same id', async () => {
      const { db, client, service } = setup();
      const first = await service.open(ana, 'ARS');
      db.localPaymentsAccount.rows[0].status = 'failed';
      client.assignAccount.mockImplementationOnce((_n, body) =>
        Promise.resolve(assigned(body.externalId, { status: 'ACTIVE' })),
      );
      const again = await service.open(ana, 'ARS');
      expect(again).toMatchObject({ id: first.id, status: 'active' });
      expect(client.assignAccount).toHaveBeenCalledTimes(2);
    });

    it('needs an active verification and refuses the shared public key, calling no one', async () => {
      const { verifications, client, service } = setup();
      verifications.operatingUser.mockRejectedValueOnce(
        ApiError.conflict(ApiErrorCode.VerificationRequired, 'not active'),
      );
      expect((await failure(service.open(ana, 'ARS'))).code).toBe(
        ApiErrorCode.VerificationRequired,
      );
      expect((await failure(service.open(publicKey, 'ARS'))).code).toBe(
        ApiErrorCode.AccountRequired,
      );
      expect(client.assignAccount).not.toHaveBeenCalled();
    });

    it('maps the partner’s refusals and drops the row', async () => {
      const { db, client, service } = setup();
      client.assignAccount.mockRejectedValueOnce(refusal(409, 'USER_STATUS'));
      expect((await failure(service.open(ana, 'MXN'))).code).toBe(
        ApiErrorCode.VerificationRequired,
      );
      client.assignAccount.mockRejectedValueOnce(
        refusal(409, 'OWNER_CONFLICT'),
      );
      expect((await failure(service.open(ana, 'MXN'))).code).toBe(
        ApiErrorCode.IdentityInUse,
      );
      expect(db.localPaymentsAccount.rows).toEqual([]);
    });
  });

  it('answers another account’s or network’s account as missing', async () => {
    const { service } = setup();
    const opened = await service.open(ana, 'ARS');
    for (const caller of [bruno, anaProduction]) {
      expect((await failure(service.view(caller, opened.id))).getStatus()).toBe(
        404,
      );
      expect(
        (
          await failure(
            service.transfers(caller, opened.id, { take: 20, skip: 0 }),
          )
        ).getStatus(),
      ).toBe(404);
    }
    expect((await service.list(bruno, { take: 20, skip: 0 })).total).toBe(0);
  });

  it('refreshes a pending account on read, at most every 15 seconds', async () => {
    const { db, client, service } = setup();
    const opened = await service.open(ana, 'ARS');
    client.account.mockResolvedValue(assigned(opened.id, { status: 'ACTIVE' }));

    expect((await service.view(ana, opened.id)).status).toBe('pending');
    db.localPaymentsAccount.rows[0].checkedAt = new Date(0);
    expect((await service.view(ana, opened.id)).status).toBe('active');
    expect(client.account).toHaveBeenCalledWith('testnet', CVU);
  });

  describe('reports from the partner', () => {
    it('moves an account forward only', async () => {
      const { db, service } = setup();
      const opened = await service.open(ana, 'ARS');

      await expect(
        service.applyReported('testnet', {
          externalId: opened.id,
          status: 'ACTIVE',
        }),
      ).resolves.toBe(true);
      await service.applyReported('testnet', {
        address: CVU,
        status: 'PENDING',
      });
      expect(db.localPaymentsAccount.rows[0].status).toBe('active');
      await expect(
        service.applyReported('public', {
          externalId: opened.id,
          status: 'INACTIVE',
        }),
      ).resolves.toBe(false);
    });

    it('records a deposit once, keeps no name or tax id, and lets a newer report win', async () => {
      const { db, service } = setup();
      const opened = await service.open(ana, 'ARS');
      const deposit = {
        id: 't1',
        type: 'DEPOSIT',
        from: '0140000003000012345678',
        fromName: 'Juan Pérez',
        fromLegalId: '20-87654321-0',
        to: CVU,
        currency: 'ARS',
        amount: '50000.00',
        status: 'PENDING',
        creationTime: '2026-12-03T15:10:00.000Z',
        updatedAt: '2026-12-03T15:10:00.000Z',
      };

      await service.applyTransfer('testnet', deposit);
      await service.applyTransfer('testnet', {
        ...deposit,
        status: 'COMPLETED',
        updatedAt: '2026-12-03T15:10:05.000Z',
      });
      await service.applyTransfer('testnet', deposit);

      const listed = await service.transfers(ana, opened.id, {
        take: 20,
        skip: 0,
      });
      expect(listed.total).toBe(1);
      expect(listed.data[0]).toMatchObject({
        direction: 'deposit',
        status: 'completed',
        amount: '50000',
        filledAmount: '50000',
        counterpartyHint: '5678',
        createdAt: '2026-12-03T15:10:00.000Z',
      });
      expect(JSON.stringify(db.localPaymentsAccountTransfer.rows)).not.toMatch(
        /Juan|87654321|0140000003/,
      );
      await expect(
        service.applyTransfer('testnet', { ...deposit, to: 'someone-else' }),
      ).resolves.toBe(false);
      await expect(service.applyTransfer('public', deposit)).resolves.toBe(
        false,
      );
    });

    it('lowers what a transfer delivers on each return, and cancels it on a full one', async () => {
      const { db, service } = setup();
      await service.open(ana, 'ARS');
      await service.applyTransfer('testnet', {
        id: 't1',
        type: 'DEPOSIT',
        to: CVU,
        amount: '100.00',
        status: 'COMPLETED',
      });

      await service.applyReversal('testnet', {
        transferId: 't1',
        reversalId: 'r1',
        filledAmount: '60',
      });
      // A late, older return never raises it again.
      await service.applyReversal('testnet', {
        transferId: 't1',
        reversalId: 'r0',
        filledAmount: '80',
      });
      expect(db.localPaymentsAccountTransfer.rows[0]).toMatchObject({
        filledAmount: '60',
        status: 'completed',
      });

      await service.applyReversal('testnet', {
        transferId: 't1',
        reversalId: 'r2',
        filledAmount: '0',
      });
      expect(db.localPaymentsAccountTransfer.rows[0]).toMatchObject({
        filledAmount: '0',
        status: 'cancelled',
      });
      await expect(
        service.applyReversal('testnet', {
          transferId: 'nope',
          filledAmount: '0',
        }),
      ).resolves.toBe(false);
    });
  });
});
