import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  WalletAppKeyStatus,
  WalletAppMode,
  WalletAppReview,
  WalletAppStatus,
} from '@generated/prisma/client';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/prisma/prisma.service';
import { keyringFrom } from '@/wallet-auth/backup-cipher';
import { verifyIdentityToken } from '@/wallet-apps/wallet-app-identity';
import { WalletAppLogoProof } from '@/wallet-apps/wallet-app-logo-proof';
import { WalletAppSourcesService } from '@/wallet-apps/wallet-app-sources.service';
import { WalletAppsService } from '@/wallet-apps/wallet-apps.service';
import {
  WALLET_APP_KEY_RETIRED_GRACE_S,
  WALLET_APP_MAX_PER_ORG,
} from '@/wallet-apps/wallet-apps.constants';

const BASE = 'https://api.example.com';
const AUTHENTIK = 'https://auth.example.com';
const APP_ID = 'app_0123456789abcdef01234567';
/** The app an identity token is issued for: its id and the chains it offers. */
const TOKEN_APP = { id: APP_ID, chains: ['stellar', 'solana'] };
const GOOGLE_SLUG = 'wa-0123456789abcdef01234567-google';
const KEYRING = keyringFrom(randomBytes(32).toString('base64'), '');

const consumer = (organizationId: string | null = 'org_1') =>
  ({
    username: 'cosmos_u1',
    credentialId: null,
    environment: 'dev',
    role: 'admin',
    permissions: [],
    organizationId,
    plan: null,
    planSwapFeeBps: null,
  }) as GatewayConsumer;

const appRow = (over: Record<string, unknown> = {}) => ({
  id: APP_ID,
  name: 'Acme',
  logoUrl: null,
  logoVerifiedOrigin: null,
  mode: WalletAppMode.ISOLATED,
  allowedOrigins: ['https://acme.example'],
  returnUrls: ['https://acme.example/auth/done'],
  methods: ['google', 'email'],
  chains: ['stellar'],
  status: WalletAppStatus.ACTIVE,
  review: null,
  reviewRequest: null,
  reviewNote: null,
  reviewedAt: null,
  oauthClients: [],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...over,
});

type KeyRow = {
  kid: string;
  appId: string;
  publicKey: string;
  sealedSeed: string;
  status: WalletAppKeyStatus;
  createdAt: Date;
  retiredAt: Date | null;
};

/** A `where` as the key store's queries use it: equality, OR, lt / gte. */
function matches(row: Record<string, unknown>, where: object = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as object[]).some((w) => matches(row, w));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const value = row[k] as Date | null;
      const range = v as { lt?: Date; gte?: Date; not?: unknown };
      if (range.lt && !(value && value < range.lt)) return false;
      if (range.gte && !(value && value >= range.gte)) return false;
      return true;
    }
    return row[k] === v;
  });
}

/**
 * `wallet_app_key` in memory, with the migration's partial unique index (one
 * ACTIVE key per app), so sealing, rotation and verification run for real.
 */
function keyStore() {
  const rows: KeyRow[] = [];
  const unique = Object.assign(new Error('Unique constraint failed'), {
    code: 'P2002',
  });
  return {
    rows,
    findFirst: jest.fn(({ where }: { where: object }) =>
      Promise.resolve(rows.find((r) => matches(r, where)) ?? null),
    ),
    // As the queries order them: the active key first, then newest first.
    findMany: jest.fn(({ where }: { where: object }) =>
      Promise.resolve(
        rows
          .filter((r) => matches(r, where))
          .sort(
            (a, b) =>
              a.status.localeCompare(b.status) ||
              b.createdAt.getTime() - a.createdAt.getTime(),
          ),
      ),
    ),
    create: jest.fn(({ data }: { data: Partial<KeyRow> }) => {
      const row = {
        status: WalletAppKeyStatus.ACTIVE,
        createdAt: new Date(),
        retiredAt: null,
        ...data,
      } as KeyRow;
      if (
        row.status === WalletAppKeyStatus.ACTIVE &&
        rows.some((r) => r.appId === row.appId && r.status === row.status)
      ) {
        return Promise.reject(unique);
      }
      rows.push(row);
      return Promise.resolve(row);
    }),
    updateMany: jest.fn(
      ({ where, data }: { where: object; data: Partial<KeyRow> }) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: hit.length });
      },
    ),
    deleteMany: jest.fn(({ where }: { where: object }) => {
      const keep = rows.filter((r) => !matches(r, where));
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return Promise.resolve({ count });
    }),
  };
}

function makeService(
  settings: {
    publicBaseUrl?: string;
    backupKeyring?: typeof KEYRING;
  } = {},
  origin: string | null = AUTHENTIK,
) {
  const walletAppKey = keyStore();
  const prisma = {
    walletApp: {
      count: jest.fn().mockResolvedValue(0),
      // As the select would answer it: never the owner, never the keys.
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const { organizationId: _owner, keys: _keys, ...rest } = data;
        return Promise.resolve(appRow(rest));
      }),
      findFirst: jest.fn().mockResolvedValue(appRow()),
      findMany: jest.fn().mockResolvedValue([appRow()]),
      findUnique: jest.fn().mockResolvedValue(appRow()),
      update: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve(appRow(args.data)),
      ),
      delete: jest.fn().mockResolvedValue(appRow()),
    },
    walletAppKey,
    walletAppOAuthClient: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(
        ({ create }: { create: { method: string; clientId: string } }) =>
          Promise.resolve({
            method: create.method,
            clientId: create.clientId,
            updatedAt: new Date(0),
          }),
      ),
      delete: jest.fn().mockResolvedValue({}),
    },
    walletLoginCode: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    walletAuthHandshake: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    walletAccount: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
    // The array form: every statement was already built, so the test reads the
    // calls in order; Postgres runs them as one.
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    walletAppUser: {
      count: jest.fn().mockResolvedValue(3),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({ id: 'appuser_1' }),
    },
  };
  const config = {
    get: jest.fn().mockReturnValue({
      publicBaseUrl: BASE,
      backupKeyring: KEYRING,
      ...settings,
    }),
  } as unknown as ConfigService<AppConfig, true>;
  const sources = {
    origin,
    save: jest.fn().mockResolvedValue(GOOGLE_SLUG),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  // The logo's domain proof: no domain proves anything unless a test says so.
  const logoProof = { verify: jest.fn().mockResolvedValue(null) };
  const service = new WalletAppsService(
    prisma as unknown as PrismaService,
    config,
    sources as unknown as WalletAppSourcesService,
    logoProof as unknown as WalletAppLogoProof,
  );
  return { service, prisma, sources, logoProof };
}

const createDto = {
  name: 'Acme',
  mode: 'isolated' as const,
  allowedOrigins: ['https://acme.example'],
  returnUrls: ['https://acme.example/auth/done'],
  methods: ['email', 'google'] as ('email' | 'google')[],
};

describe('WalletAppsService', () => {
  describe('registry', () => {
    it('refuses a key that belongs to no organization', async () => {
      const { service } = makeService();
      await expect(
        service.create(consumer(null), createDto),
      ).rejects.toMatchObject({
        code: ApiErrorCode.WalletAppOrganizationRequired,
      });
      await expect(service.findAll(consumer(null))).rejects.toMatchObject({
        code: ApiErrorCode.WalletAppOrganizationRequired,
      });
    });

    it('creates the app under the caller’s organization with a fresh id', async () => {
      const { service, prisma } = makeService();
      const app = await service.create(consumer(), createDto);
      const data = prisma.walletApp.create.mock.calls[0][0].data;
      expect(data.organizationId).toBe('org_1');
      expect(data.id).toMatch(/^app_[0-9a-f]{24}$/);
      expect(data.mode).toBe(WalletAppMode.ISOLATED);
      // Canonical order, whatever order the request listed them in.
      expect(data.methods).toEqual(['google', 'email']);
      // No chains named: Stellar, as wherever a request names no chain.
      expect(data.chains).toEqual(['stellar']);
      expect(app).toMatchObject({
        mode: 'isolated',
        status: 'active',
        review: null,
        jwksUrl: `${BASE}/v1/wallet-apps/jwks/${String(data.id)}`,
      });
      expect(app).not.toHaveProperty('organizationId');
    });

    it('keeps the chains the developer chose, in the service’s order', async () => {
      const { service, prisma } = makeService();
      await service.create(consumer(), {
        ...createDto,
        chains: ['arc', 'solana', 'stellar'],
      });
      expect(prisma.walletApp.create.mock.calls[0][0].data.chains).toEqual([
        'stellar',
        'solana',
        'arc',
      ]);
      await service.update(consumer(), APP_ID, { chains: ['monad'] });
      expect(prisma.walletApp.update.mock.calls[0][0].data).toEqual({
        chains: ['monad'],
      });
    });

    it('takes any wallet chain on an isolated app, the four chains only on a shared one', async () => {
      const { service, prisma } = makeService();
      await service.create(consumer(), {
        ...createDto,
        chains: ['tron', 'btc', 'stellar'],
      });
      expect(prisma.walletApp.create.mock.calls[0][0].data.chains).toEqual([
        'stellar',
        'btc',
        'tron',
      ]);
      await expect(
        service.create(consumer(), {
          ...createDto,
          mode: 'shared',
          reviewRequest: 'A loyalty program for our members.',
          chains: ['stellar', 'btc'],
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
      expect(prisma.walletApp.create).toHaveBeenCalledTimes(1);

      prisma.walletApp.findFirst.mockResolvedValue(
        appRow({ mode: WalletAppMode.SHARED }),
      );
      await expect(
        service.update(consumer(), APP_ID, { chains: ['eth'] }),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
      expect(prisma.walletApp.update).not.toHaveBeenCalled();
    });

    it('creates the app with a signing key of its own, its seed sealed for it', async () => {
      const { service, prisma } = makeService();
      await service.create(consumer(), createDto);
      const { id, keys } = prisma.walletApp.create.mock.calls[0][0].data as {
        id: string;
        keys: { create: { kid: string; sealedSeed: string }[] };
      };
      const [key] = keys.create;
      expect(key.kid).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // Sealed at rest, bound to this app and kid: never the bare seed.
      expect(key.sealedSeed).toMatch(/^enc1:/);
      expect(id).toMatch(/^app_/);
    });

    it('creates a shared app waiting for Cosmos, with its request', async () => {
      const { service, prisma } = makeService();
      const app = await service.create(consumer(), {
        ...createDto,
        mode: 'shared',
        reviewRequest: '  A loyalty program for our members.  ',
      });
      expect(prisma.walletApp.create.mock.calls[0][0].data).toMatchObject({
        mode: WalletAppMode.SHARED,
        review: WalletAppReview.PENDING,
        reviewRequest: 'A loyalty program for our members.',
      });
      expect(app.review).toEqual({
        status: 'pending',
        request: 'A loyalty program for our members.',
        note: null,
        reviewedAt: null,
      });
    });

    it('refuses a review request on an isolated app', async () => {
      const { service, prisma } = makeService();
      await expect(
        service.create(consumer(), {
          ...createDto,
          reviewRequest: 'A loyalty program for our members.',
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
      expect(prisma.walletApp.create).not.toHaveBeenCalled();
    });

    it('names every origin and return URL that could never match', async () => {
      const { service, prisma } = makeService();
      const error = await service
        .create(consumer(), {
          ...createDto,
          allowedOrigins: ['https://acme.example/', 'http://acme.example'],
          returnUrls: ['javascript:alert(1)'],
        })
        .catch((e: { code: string; getResponse: () => unknown }) => e);
      expect(error).toMatchObject({ code: ApiErrorCode.ValidationFailed });
      expect(
        (error as { getResponse: () => { message: string[] } }).getResponse()
          .message,
      ).toEqual([
        expect.stringContaining('"https://acme.example/"'),
        expect.stringContaining('"http://acme.example"'),
        expect.stringContaining('"javascript:alert(1)"'),
      ]);
      expect(prisma.walletApp.create).not.toHaveBeenCalled();
    });

    it('stops at the per-organization ceiling', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.count.mockResolvedValue(WALLET_APP_MAX_PER_ORG);
      await expect(service.create(consumer(), createDto)).rejects.toMatchObject(
        { code: ApiErrorCode.WalletAppLimit },
      );
    });

    it('lists and reads only the caller’s organization', async () => {
      const { service, prisma } = makeService();
      await service.findAll(consumer());
      expect(prisma.walletApp.findMany.mock.calls[0][0].where).toEqual({
        organizationId: 'org_1',
      });
      await service.findOne(consumer(), APP_ID);
      expect(prisma.walletApp.findFirst.mock.calls[0][0].where).toEqual({
        id: APP_ID,
        organizationId: 'org_1',
      });
    });

    it('answers another organization’s app as a missing one', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findFirst.mockResolvedValue(null);
      await expect(service.findOne(consumer(), APP_ID)).rejects.toMatchObject({
        code: ApiErrorCode.NotFound,
      });
    });

    it('answers a value that is not an app id as missing, before the table is read', async () => {
      const { service, prisma } = makeService();
      await expect(
        service.findOne(consumer(), 'not-an-id'),
      ).rejects.toMatchObject({ code: ApiErrorCode.NotFound });
      expect(prisma.walletApp.findFirst).not.toHaveBeenCalled();
    });

    it('counts users, lists keys and OAuth clients on the read of one app', async () => {
      const { service, prisma } = makeService();
      prisma.walletAppOAuthClient.findMany.mockResolvedValue([
        { method: 'google', clientId: 'gid', updatedAt: new Date(5) },
      ]);
      const app = await service.findOne(consumer(), APP_ID);
      expect(app.users).toEqual({ total: 3, active30d: 3 });
      expect(app.keys).toEqual([]);
      // Both providers, each with the redirect URI to register before saving.
      expect(app.oauthClients).toEqual([
        {
          method: 'google',
          clientId: 'gid',
          redirectUri: `${AUTHENTIK}/source/oauth/callback/${GOOGLE_SLUG}/`,
          updatedAt: new Date(5),
        },
        {
          method: 'github',
          clientId: null,
          redirectUri: `${AUTHENTIK}/source/oauth/callback/wa-0123456789abcdef01234567-github/`,
          updatedAt: null,
        },
      ]);
    });

    it('keeps the mode fixed and disables instead of deleting', async () => {
      const { service, prisma } = makeService();
      await expect(
        service.update(consumer(), APP_ID, { mode: 'shared' }),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });

      const updated = await service.update(consumer(), APP_ID, {
        status: 'disabled',
      });
      expect(prisma.walletApp.update.mock.calls[0][0].data).toEqual({
        status: WalletAppStatus.DISABLED,
      });
      expect(updated.status).toBe('disabled');
    });

    describe('a shared app’s review', () => {
      const shared = (review: WalletAppReview) =>
        appRow({ mode: WalletAppMode.SHARED, review, reviewRequest: 'Why' });

      it('goes back to review when an approved app changes what its users see', async () => {
        const { service, prisma } = makeService();
        prisma.walletApp.findFirst.mockResolvedValue(
          shared(WalletAppReview.APPROVED),
        );
        await service.update(consumer(), APP_ID, { name: 'Acme Pro' });
        expect(prisma.walletApp.update.mock.calls[0][0].data).toMatchObject({
          review: WalletAppReview.PENDING,
          reviewedAt: null,
          reviewedBy: null,
        });
      });

      it('stays approved for a change its users do not see', async () => {
        const { service, prisma } = makeService();
        prisma.walletApp.findFirst.mockResolvedValue(
          shared(WalletAppReview.APPROVED),
        );
        await service.update(consumer(), APP_ID, {
          name: 'Acme',
          allowedOrigins: ['https://acme.example'],
          methods: ['email'],
        });
        expect(
          prisma.walletApp.update.mock.calls[0][0].data,
        ).not.toHaveProperty('review');
      });

      it('asks again after a rejection, clearing Cosmos’s note', async () => {
        const { service, prisma } = makeService();
        prisma.walletApp.findFirst.mockResolvedValue(
          shared(WalletAppReview.REJECTED),
        );
        await service.requestReview(consumer(), APP_ID, {
          request: ' A better reason, with details. ',
        });
        expect(prisma.walletApp.update.mock.calls[0][0].data).toEqual({
          review: WalletAppReview.PENDING,
          reviewRequest: 'A better reason, with details.',
          reviewNote: null,
          reviewedAt: null,
          reviewedBy: null,
        });
      });

      it.each([
        ['an isolated app', appRow()],
        ['an approved app', shared(WalletAppReview.APPROVED)],
      ])('has nothing to ask for %s', async (_label, row) => {
        const { service, prisma } = makeService();
        prisma.walletApp.findFirst.mockResolvedValue(row);
        await expect(
          service.requestReview(consumer(), APP_ID, {
            request: 'A better reason, with details.',
          }),
        ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
        expect(prisma.walletApp.update).not.toHaveBeenCalled();
      });
    });

    it('deletes the app’s Authentik sources before the app', async () => {
      const { service, prisma, sources } = makeService();
      prisma.walletAppOAuthClient.findMany.mockResolvedValue([
        { sourceSlug: GOOGLE_SLUG },
      ]);
      await service.remove(consumer(), APP_ID);
      expect(sources.remove).toHaveBeenCalledWith(GOOGLE_SLUG);
      expect(sources.remove.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.walletApp.delete.mock.invocationCallOrder[0],
      );
    });

    it('keeps the app when Authentik could not delete its source', async () => {
      const { service, prisma, sources } = makeService();
      prisma.walletAppOAuthClient.findMany.mockResolvedValue([
        { sourceSlug: GOOGLE_SLUG },
      ]);
      sources.remove.mockRejectedValue(
        ApiError.badGateway(ApiErrorCode.ProviderUnavailable, 'down'),
      );
      await expect(service.remove(consumer(), APP_ID)).rejects.toMatchObject({
        code: ApiErrorCode.ProviderUnavailable,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('deletes the app with its whole realm, in one transaction', async () => {
      const { service, prisma } = makeService();
      await expect(service.remove(consumer(), APP_ID)).resolves.toEqual({
        id: APP_ID,
        deleted: true,
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const realm = { where: { realm: APP_ID } };
      expect(prisma.walletLoginCode.deleteMany).toHaveBeenCalledWith(realm);
      expect(prisma.walletAuthHandshake.deleteMany).toHaveBeenCalledWith(realm);
      expect(prisma.walletAccount.deleteMany).toHaveBeenCalledWith(realm);
      expect(prisma.walletApp.delete).toHaveBeenCalledWith({
        where: { id: APP_ID },
      });
      // The realm first, the app last: a sign-in racing the delete finds no app.
      const order = [
        prisma.walletLoginCode.deleteMany,
        prisma.walletAuthHandshake.deleteMany,
        prisma.walletAccount.deleteMany,
        prisma.walletApp.delete,
      ].map((f) => f.mock.invocationCallOrder[0]);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('deletes nothing of another organization, or for a key with none', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findFirst.mockResolvedValue(null);
      await expect(service.remove(consumer(), APP_ID)).rejects.toMatchObject({
        code: ApiErrorCode.NotFound,
      });
      await expect(
        service.remove(consumer(null), APP_ID),
      ).rejects.toMatchObject({
        code: ApiErrorCode.WalletAppOrganizationRequired,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.walletAccount.deleteMany).not.toHaveBeenCalled();
    });

    it('lists users with their wallets on the app’s chains, newest seen first', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findFirst.mockResolvedValue(
        appRow({ chains: ['stellar', 'solana'] }),
      );
      prisma.walletAppUser.findMany.mockResolvedValue([
        {
          id: 'appuser_1',
          createdAt: new Date(0),
          lastSeenAt: new Date(1),
          walletAccount: {
            email: 'ada@example.com',
            name: 'Ada',
            avatar: null,
            method: 'GOOGLE',
            chain: 'stellar',
            address: 'GA',
            backups: [
              { chain: 'stellar', address: 'GA' },
              { chain: 'solana', address: 'So1' },
              // Monad is not one of the app's chains: kept, and not listed.
              { chain: 'monad', address: '0xabc' },
            ],
          },
        },
      ]);
      const page = await service.listUsers(consumer(), APP_ID, {
        take: 50,
        skip: 0,
      });
      expect(prisma.walletAppUser.findMany.mock.calls[0][0]).toMatchObject({
        where: { appId: APP_ID },
        orderBy: { lastSeenAt: 'desc' },
      });
      expect(page.data[0]).toMatchObject({
        id: 'appuser_1',
        method: 'google',
        wallets: [
          { chain: 'stellar', address: 'GA' },
          { chain: 'solana', address: 'So1' },
        ],
      });
    });
  });

  describe('resolveForSignIn', () => {
    it('is the Cosmos Pay Wallet when no app is named', async () => {
      const { service, prisma } = makeService();
      await expect(
        service.resolveForSignIn(undefined, undefined),
      ).resolves.toBeNull();
      await expect(
        service.resolveForSignIn('  ', undefined),
      ).resolves.toBeNull();
      expect(prisma.walletApp.findUnique).not.toHaveBeenCalled();
    });

    it('answers an active isolated app called from one of its origins', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValue(
        appRow({
          oauthClients: [{ method: 'google', sourceSlug: GOOGLE_SLUG }],
        }),
      );
      await expect(
        service.resolveForSignIn(APP_ID, 'https://acme.example'),
      ).resolves.toEqual({
        id: APP_ID,
        name: 'Acme',
        emailLogoUrl: null,
        methods: ['google', 'email'],
        chains: ['stellar'],
        returnUrls: ['https://acme.example/auth/done'],
        oauthSources: { google: GOOGLE_SLUG },
      });
    });

    it('hands the sign-in email the logo only from the domain that proved it is the app’s', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValueOnce(
        appRow({
          logoUrl: 'https://acme.example/logo.png',
          logoVerifiedOrigin: 'https://acme.example',
        }),
      );
      await expect(
        service.resolveForSignIn(APP_ID, 'https://acme.example'),
      ).resolves.toMatchObject({
        emailLogoUrl: 'https://acme.example/logo.png',
      });

      // On one of the app's origins, but never proven: an origin is only typed.
      prisma.walletApp.findUnique.mockResolvedValueOnce(
        appRow({ logoUrl: 'https://acme.example/logo.png' }),
      );
      await expect(
        service.resolveForSignIn(APP_ID, 'https://acme.example'),
      ).resolves.toMatchObject({ emailLogoUrl: null });
    });

    describe('the logo’s domain proof', () => {
      it('reads the proof when a save sends a logo, and keeps the proven origin', async () => {
        const { service, prisma, logoProof } = makeService();
        logoProof.verify.mockResolvedValueOnce('https://acme.example');
        const app = await service.update(consumer(), APP_ID, {
          logoUrl: 'https://acme.example/logo.png',
        });
        expect(logoProof.verify).toHaveBeenCalledWith(
          'https://acme.example/logo.png',
          APP_ID,
        );
        const { data } = prisma.walletApp.update.mock.calls[0][0];
        expect(data).toMatchObject({
          logoUrl: 'https://acme.example/logo.png',
          logoVerifiedOrigin: 'https://acme.example',
        });
        expect(data.logoVerifiedAt).toBeInstanceOf(Date);
        expect(app).toMatchObject({ logoInEmail: true });
        expect(app).not.toHaveProperty('logoVerifiedOrigin');
      });

      it('clears an earlier proof when the new logo’s domain proves nothing', async () => {
        const { service, prisma } = makeService();
        prisma.walletApp.findFirst.mockResolvedValueOnce(
          appRow({
            logoUrl: 'https://acme.example/logo.png',
            logoVerifiedOrigin: 'https://acme.example',
          }),
        );
        const app = await service.update(consumer(), APP_ID, {
          logoUrl: 'https://bank.example/logo.png',
        });
        expect(prisma.walletApp.update.mock.calls[0][0].data).toMatchObject({
          logoUrl: 'https://bank.example/logo.png',
          logoVerifiedOrigin: null,
          logoVerifiedAt: null,
        });
        expect(app).toMatchObject({ logoInEmail: false });
      });

      it('reads nothing on a save that sends no logo, and never at create', async () => {
        const { service, prisma, logoProof } = makeService();
        await service.update(consumer(), APP_ID, { name: 'Acme Pay' });
        await service.create(consumer(), {
          ...createDto,
          logoUrl: 'https://acme.example/logo.png',
        });
        expect(logoProof.verify).not.toHaveBeenCalled();
        expect(
          prisma.walletApp.update.mock.calls[0][0].data,
        ).not.toHaveProperty('logoVerifiedOrigin');
        expect(
          prisma.walletApp.create.mock.calls[0][0].data,
        ).not.toHaveProperty('logoVerifiedOrigin');
      });
    });

    it.each([WalletAppReview.PENDING, WalletAppReview.REJECTED])(
      'refuses a shared app Cosmos has not approved (%s), saying so',
      async (review) => {
        const { service, prisma } = makeService();
        prisma.walletApp.findUnique.mockResolvedValue(
          appRow({ mode: WalletAppMode.SHARED, review }),
        );
        await expect(
          service.resolveForSignIn(APP_ID, 'https://acme.example'),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletAppNotApproved });
      },
    );

    it('refuses another page', async () => {
      const { service } = makeService();
      await expect(
        service.resolveForSignIn(APP_ID, 'https://phish.example'),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletAppOriginNotAllowed });
      await expect(
        service.resolveForSignIn(APP_ID, undefined),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletAppOriginNotAllowed });
    });

    it.each([
      ['a disabled app', { status: WalletAppStatus.DISABLED }],
      [
        'an approved shared app (its users sign in in the Cosmos Pay Wallet)',
        { mode: WalletAppMode.SHARED, review: WalletAppReview.APPROVED },
      ],
      [
        'a disabled shared app, as missing',
        {
          mode: WalletAppMode.SHARED,
          review: WalletAppReview.PENDING,
          status: WalletAppStatus.DISABLED,
        },
      ],
    ])('refuses %s', async (_label, over) => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValue(appRow(over));
      await expect(
        service.resolveForSignIn(APP_ID, 'https://acme.example'),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletAppUnavailable });
    });

    it('refuses an unknown or malformed id', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValue(null);
      await expect(
        service.resolveForSignIn(APP_ID, 'https://acme.example'),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletAppUnavailable });
      await expect(
        service.resolveForSignIn('app_nope', 'https://acme.example'),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletAppUnavailable });
    });
  });

  describe('returnUrlsOf', () => {
    it('leaves the Cosmos Pay Wallet to the deployment list', async () => {
      const { service } = makeService();
      await expect(service.returnUrlsOf('cosmos')).resolves.toBeNull();
    });

    it('answers an active app’s list and nothing for a disabled one', async () => {
      const { service, prisma } = makeService();
      await expect(service.returnUrlsOf(APP_ID)).resolves.toEqual([
        'https://acme.example/auth/done',
      ]);
      prisma.walletApp.findUnique.mockResolvedValue(
        appRow({ status: WalletAppStatus.DISABLED }),
      );
      await expect(service.returnUrlsOf(APP_ID)).resolves.toEqual([]);
    });
  });

  describe('brandOf', () => {
    it('shows nothing of the Cosmos Pay Wallet’s own realm', async () => {
      const { service, prisma } = makeService();
      await expect(service.brandOf('cosmos')).resolves.toBeNull();
      expect(prisma.walletApp.findUnique).not.toHaveBeenCalled();
    });

    it('shows an active app’s name, and its logo only once its domain proved it', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValue(
        appRow({ logoUrl: 'https://acme.example/logo.png' }),
      );
      await expect(service.brandOf(APP_ID)).resolves.toEqual({
        name: 'Acme',
        logoUrl: null,
      });
      prisma.walletApp.findUnique.mockResolvedValue(
        appRow({
          logoUrl: 'https://acme.example/logo.png',
          logoVerifiedOrigin: 'https://acme.example',
        }),
      );
      await expect(service.brandOf(APP_ID)).resolves.toEqual({
        name: 'Acme',
        logoUrl: 'https://acme.example/logo.png',
      });
    });

    it('never shows a logo hosted on another origin than the proven one', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValue(
        appRow({
          logoUrl: 'https://cdn.elsewhere.example/logo.png',
          logoVerifiedOrigin: 'https://acme.example',
        }),
      );
      await expect(service.brandOf(APP_ID)).resolves.toEqual({
        name: 'Acme',
        logoUrl: null,
      });
    });

    it('shows nothing of a disabled app or an id that is not one', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockResolvedValue(
        appRow({ status: WalletAppStatus.DISABLED }),
      );
      await expect(service.brandOf(APP_ID)).resolves.toBeNull();
      prisma.walletApp.findUnique.mockClear();
      await expect(service.brandOf('not-an-app')).resolves.toBeNull();
      expect(prisma.walletApp.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('identity tokens', () => {
    const account = {
      email: 'ada@example.com',
      name: 'Ada',
      avatar: null,
      method: 'GOOGLE',
      chain: 'stellar',
      address: 'GA',
      backups: [{ chain: 'stellar', address: 'GA' }],
    };

    it('issues a token the app’s own key set verifies, for this app only', async () => {
      const { service } = makeService();
      const { identityToken } = await service.issueIdentityToken(
        TOKEN_APP,
        'appuser_1',
        account,
      );
      const { keys } = await service.jwks(APP_ID);
      const payload = verifyIdentityToken(identityToken, {
        jwks: keys,
        issuer: BASE,
        appId: APP_ID,
      });
      expect(payload).toMatchObject({
        sub: 'appuser_1',
        auth_method: 'google',
        wallets: [{ chain: 'stellar', address: 'GA' }],
      });
    });

    it('lists only the wallets on the app’s chains', async () => {
      const { service } = makeService();
      const { identityToken } = await service.issueIdentityToken(
        TOKEN_APP,
        'appuser_1',
        {
          ...account,
          backups: [
            { chain: 'monad', address: '0xabc' },
            { chain: 'solana', address: 'So1' },
            { chain: 'stellar', address: 'GA' },
          ],
        },
      );
      const { keys } = await service.jwks(APP_ID);
      const payload = verifyIdentityToken(identityToken, {
        jwks: keys,
        issuer: BASE,
        appId: APP_ID,
      });
      // Monad is not one of the app's chains: the wallet stays, unlisted.
      expect(payload?.wallets).toEqual([
        { chain: 'stellar', address: 'GA' },
        { chain: 'solana', address: 'So1' },
      ]);
    });

    it('signs each app with its own key: another app’s key set does not verify it', async () => {
      const OTHER = 'app_ffffffffffffffffffffffff';
      const { service, prisma } = makeService();
      prisma.walletApp.findUnique.mockImplementation(
        ({ where }: { where: { id: string } }) =>
          Promise.resolve(appRow({ id: where.id })),
      );
      const { identityToken } = await service.issueIdentityToken(
        TOKEN_APP,
        'appuser_1',
        account,
      );
      const other = await service.jwks(OTHER);
      const mine = await service.jwks(APP_ID);
      expect(other.keys[0].kid).not.toBe(mine.keys[0].kid);
      expect(
        verifyIdentityToken(identityToken, {
          jwks: other.keys,
          issuer: BASE,
          appId: APP_ID,
        }),
      ).toBeNull();
    });

    it('makes the first key once, even when two requests race for it', async () => {
      const { service, prisma } = makeService();
      const [a, b] = await Promise.all([
        service.jwks(APP_ID),
        service.jwks(APP_ID),
      ]);
      expect(prisma.walletAppKey.rows).toHaveLength(1);
      expect(a.keys).toEqual(b.keys);
    });

    it('publishes public keys only, and nothing for a missing app', async () => {
      const { service, prisma } = makeService();
      const { keys } = await service.jwks(APP_ID);
      expect(Object.keys(keys[0]).sort()).toEqual(
        ['alg', 'crv', 'kid', 'kty', 'use', 'x'].sort(),
      );
      prisma.walletApp.findUnique.mockResolvedValue(null);
      await expect(service.jwks(APP_ID)).rejects.toMatchObject({
        code: ApiErrorCode.NotFound,
      });
      await expect(service.jwks('not-an-id')).rejects.toMatchObject({
        code: ApiErrorCode.NotFound,
      });
    });

    it('rotates: the old key retires and stays published, then signs nothing', async () => {
      const { service } = makeService();
      const { identityToken } = await service.issueIdentityToken(
        TOKEN_APP,
        'appuser_1',
        account,
      );
      const { data } = await service.rotateKey(consumer(), APP_ID, {});
      expect(data.map((k) => k.status)).toEqual(['active', 'retired']);
      const { keys } = await service.jwks(APP_ID);
      // A token from before the rotation still verifies.
      expect(
        verifyIdentityToken(identityToken, {
          jwks: keys,
          issuer: BASE,
          appId: APP_ID,
        }),
      ).not.toBeNull();
      // New tokens use the new key.
      const next = await service.issueIdentityToken(TOKEN_APP, 'u', account);
      const header = JSON.parse(
        Buffer.from(next.identityToken.split('.')[0], 'base64url').toString(),
      ) as { kid: string };
      expect(header.kid).toBe(data[0].kid);
    });

    it('drops the old keys at once with revokePrevious', async () => {
      const { service } = makeService();
      const { identityToken } = await service.issueIdentityToken(
        TOKEN_APP,
        'appuser_1',
        account,
      );
      const { data } = await service.rotateKey(consumer(), APP_ID, {
        revokePrevious: true,
      });
      expect(data.map((k) => k.status)).toEqual(['active']);
      const { keys } = await service.jwks(APP_ID);
      expect(
        verifyIdentityToken(identityToken, {
          jwks: keys,
          issuer: BASE,
          appId: APP_ID,
        }),
      ).toBeNull();
    });

    it('forgets retired keys past their grace on the next rotation', async () => {
      const { service, prisma } = makeService();
      await service.rotateKey(consumer(), APP_ID, {});
      await service.rotateKey(consumer(), APP_ID, {});
      const old = new Date(
        Date.now() - (WALLET_APP_KEY_RETIRED_GRACE_S + 60) * 1000,
      );
      prisma.walletAppKey.rows
        .filter((r) => r.status === WalletAppKeyStatus.RETIRED)
        .forEach((r) => (r.retiredAt = old));
      expect((await service.jwks(APP_ID)).keys).toHaveLength(1);
      await service.rotateKey(consumer(), APP_ID, {});
      expect(prisma.walletAppKey.rows).toHaveLength(2);
    });

    it('rotates only the caller’s organization’s app', async () => {
      const { service, prisma } = makeService();
      prisma.walletApp.findFirst.mockResolvedValue(null);
      await expect(
        service.rotateKey(consumer(), APP_ID, {}),
      ).rejects.toMatchObject({ code: ApiErrorCode.NotFound });
      expect(prisma.walletAppKey.rows).toHaveLength(0);
    });

    it('is misconfigured, not broken, without its keyring or issuer', async () => {
      await expect(
        makeService({
          backupKeyring: { current: null, previous: [] },
        }).service.jwks(APP_ID),
      ).rejects.toMatchObject({ code: ApiErrorCode.Misconfigured });
      await expect(
        makeService({ publicBaseUrl: '' }).service.issueIdentityToken(
          TOKEN_APP,
          'appuser_1',
          account,
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.Misconfigured });
    });

    it('refuses to sign with a key the keyring no longer opens', async () => {
      const ctx = makeService();
      await ctx.service.jwks(APP_ID);
      const other = makeService({
        backupKeyring: keyringFrom(randomBytes(32).toString('base64'), ''),
      });
      other.prisma.walletAppKey.rows.push(...ctx.prisma.walletAppKey.rows);
      await expect(
        other.service.issueIdentityToken(TOKEN_APP, 'u', account),
      ).rejects.toMatchObject({ code: ApiErrorCode.Misconfigured });
    });

    it('records a sign-in as one row per app and account', async () => {
      const { service, prisma } = makeService();
      await service.recordUser(APP_ID, 'acc_1');
      expect(prisma.walletAppUser.upsert.mock.calls[0][0]).toMatchObject({
        where: {
          appId_walletAccountId: { appId: APP_ID, walletAccountId: 'acc_1' },
        },
      });
    });
  });

  describe('OAuth clients', () => {
    const client = { clientId: ' gid ', clientSecret: ' gsecret ' };

    it('hands the credentials to Authentik and keeps only the client id', async () => {
      const { service, prisma, sources } = makeService();
      const saved = await service.saveOAuthClient(
        consumer(),
        APP_ID,
        'google',
        client,
      );
      expect(sources.save).toHaveBeenCalledWith(APP_ID, 'google', {
        clientId: 'gid',
        clientSecret: 'gsecret',
      });
      expect(prisma.walletAppOAuthClient.upsert.mock.calls[0][0]).toEqual({
        where: { appId_method: { appId: APP_ID, method: 'google' } },
        create: {
          appId: APP_ID,
          method: 'google',
          sourceSlug: GOOGLE_SLUG,
          clientId: 'gid',
        },
        update: { clientId: 'gid', sourceSlug: GOOGLE_SLUG },
        select: { method: true, clientId: true, updatedAt: true },
      });
      // The secret is written nowhere here, and never answered back.
      expect(
        JSON.stringify(prisma.walletAppOAuthClient.upsert.mock.calls),
      ).not.toContain('gsecret');
      expect(JSON.stringify(saved)).not.toContain('gsecret');
      expect(saved).toMatchObject({
        method: 'google',
        clientId: 'gid',
        redirectUri: `${AUTHENTIK}/source/oauth/callback/${GOOGLE_SLUG}/`,
      });
    });

    it('takes clients for Google and GitHub only', async () => {
      const { service, sources } = makeService();
      await expect(
        service.saveOAuthClient(consumer(), APP_ID, 'x', client),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
      expect(sources.save).not.toHaveBeenCalled();
    });

    it('saves nothing for another organization’s app', async () => {
      const { service, prisma, sources } = makeService();
      prisma.walletApp.findFirst.mockResolvedValue(null);
      await expect(
        service.saveOAuthClient(consumer(), APP_ID, 'google', client),
      ).rejects.toMatchObject({ code: ApiErrorCode.NotFound });
      expect(sources.save).not.toHaveBeenCalled();
    });

    it('keeps no row when Authentik refused the client', async () => {
      const { service, prisma, sources } = makeService();
      sources.save.mockRejectedValue(
        ApiError.badGateway(ApiErrorCode.ProviderUnavailable, 'down'),
      );
      await expect(
        service.saveOAuthClient(consumer(), APP_ID, 'google', client),
      ).rejects.toMatchObject({ code: ApiErrorCode.ProviderUnavailable });
      expect(prisma.walletAppOAuthClient.upsert).not.toHaveBeenCalled();
    });

    it('removes the Authentik source, then the row', async () => {
      const { service, prisma, sources } = makeService();
      prisma.walletAppOAuthClient.findUnique.mockResolvedValue({
        id: 'oc_1',
        sourceSlug: GOOGLE_SLUG,
      });
      const after = await service.removeOAuthClient(
        consumer(),
        APP_ID,
        'google',
      );
      expect(sources.remove).toHaveBeenCalledWith(GOOGLE_SLUG);
      expect(prisma.walletAppOAuthClient.delete).toHaveBeenCalledWith({
        where: { id: 'oc_1' },
      });
      expect(after.clientId).toBeNull();
    });

    it('answers no redirect URI where app clients cannot be held', async () => {
      const { service } = makeService({}, null);
      const app = await service.findOne(consumer(), APP_ID);
      expect(app.oauthClients?.map((c) => c.redirectUri)).toEqual([null, null]);
    });
  });
});
