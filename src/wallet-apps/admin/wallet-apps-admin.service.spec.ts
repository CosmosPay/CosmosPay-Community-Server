import {
  WalletAppMode,
  WalletAppReview,
  WalletAppStatus,
} from '@generated/prisma/client';
import { ApiErrorCode } from '@/common/errors/api-error';
import { PrismaService } from '@/prisma/prisma.service';
import { WalletAppsAdminService } from '@/wallet-apps/admin/wallet-apps-admin.service';

const APP_ID = 'app_0123456789abcdef01234567';
const ACTOR = { id: 'cosmos_owner', role: 'owner' };
const UPDATED = new Date('2026-12-06T20:00:00Z');

const row = (over: Record<string, unknown> = {}) => ({
  id: APP_ID,
  organizationId: 'org_1',
  name: 'Acme Rewards',
  logoUrl: null,
  allowedOrigins: ['https://acme.example'],
  returnUrls: [],
  methods: ['email', 'google'],
  chains: ['monad', 'stellar'],
  status: WalletAppStatus.ACTIVE,
  review: WalletAppReview.PENDING,
  reviewRequest: 'A loyalty program for our members.',
  reviewNote: null,
  reviewedAt: null,
  reviewedBy: null,
  createdAt: new Date(0),
  updatedAt: UPDATED,
  ...over,
});

function makeService() {
  const tx = {
    walletApp: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(),
    },
    adminAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    walletApp: {
      findMany: jest.fn().mockResolvedValue([row()]),
      count: jest.fn().mockResolvedValue(1),
      groupBy: jest.fn().mockResolvedValue([
        { review: WalletAppReview.PENDING, _count: { _all: 2 } },
        { review: WalletAppReview.APPROVED, _count: { _all: 5 } },
      ]),
      findUnique: jest.fn().mockResolvedValue(row()),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  tx.walletApp.findUniqueOrThrow.mockImplementation(() => {
    const data = tx.walletApp.updateMany.mock.calls[0]?.[0]?.data ?? {};
    return Promise.resolve(row(data));
  });
  const service = new WalletAppsAdminService(
    prisma as unknown as PrismaService,
  );
  return { service, prisma, tx };
}

describe('WalletAppsAdminService', () => {
  it('lists shared apps only, by review, with a count per review', async () => {
    const { service, prisma } = makeService();
    const page = await service.list({ review: 'pending', take: 20, skip: 0 });
    expect(prisma.walletApp.findMany.mock.calls[0][0].where).toEqual({
      mode: WalletAppMode.SHARED,
      review: WalletAppReview.PENDING,
    });
    expect(page.counts).toEqual({ pending: 2, approved: 5, rejected: 0 });
    expect(page.data[0]).toMatchObject({
      id: APP_ID,
      organizationId: 'org_1',
      methods: ['google', 'email'],
      chains: ['stellar', 'monad'],
      review: {
        status: 'pending',
        request: 'A loyalty program for our members.',
      },
    });
  });

  it('approves, audited in the same transaction, with who decided', async () => {
    const { service, tx } = makeService();
    const app = await service.approve(APP_ID, ACTOR, UPDATED.toISOString());
    expect(tx.walletApp.updateMany.mock.calls[0][0]).toMatchObject({
      where: {
        id: APP_ID,
        review: WalletAppReview.PENDING,
        updatedAt: UPDATED,
      },
      data: {
        review: WalletAppReview.APPROVED,
        reviewNote: null,
        reviewedBy: 'cosmos_owner',
      },
    });
    expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
      actorId: 'cosmos_owner',
      action: 'walletApps.approve',
      resourceType: 'wallet_app',
      resourceId: APP_ID,
    });
    expect(app.review.status).toBe('approved');
  });

  it('rejects with the reason, and can take an approval back', async () => {
    const { service, prisma, tx } = makeService();
    prisma.walletApp.findUnique.mockResolvedValue(
      row({ review: WalletAppReview.APPROVED }),
    );
    const app = await service.reject(
      APP_ID,
      '  Not a wallet use case.  ',
      ACTOR,
    );
    expect(tx.walletApp.updateMany.mock.calls[0][0].data).toMatchObject({
      review: WalletAppReview.REJECTED,
      reviewNote: 'Not a wallet use case.',
    });
    expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'walletApps.reject',
      metadata: {
        from: WalletAppReview.APPROVED,
        note: 'Not a wallet use case.',
      },
    });
    expect(app.review).toMatchObject({
      status: 'rejected',
      note: 'Not a wallet use case.',
    });
  });

  it('decides nothing on an app that changed since the reviewer read it', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.approve(APP_ID, ACTOR, new Date(0).toISOString()),
    ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('decides nothing when the app changed during the decision', async () => {
    const { service, tx } = makeService();
    tx.walletApp.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.approve(APP_ID, ACTOR)).rejects.toMatchObject({
      code: ApiErrorCode.ValidationFailed,
    });
    expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('refuses to decide twice the same way', async () => {
    const { service, prisma } = makeService();
    prisma.walletApp.findUnique.mockResolvedValue(
      row({ review: WalletAppReview.APPROVED }),
    );
    await expect(service.approve(APP_ID, ACTOR)).rejects.toMatchObject({
      code: ApiErrorCode.ValidationFailed,
    });
    prisma.walletApp.findUnique.mockResolvedValue(
      row({ review: WalletAppReview.REJECTED }),
    );
    await expect(
      service.reject(APP_ID, 'Still no.', ACTOR),
    ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
  });

  it('answers an isolated or missing app as missing', async () => {
    const { service, prisma } = makeService();
    prisma.walletApp.findUnique.mockResolvedValue(row({ review: null }));
    await expect(service.approve(APP_ID, ACTOR)).rejects.toMatchObject({
      code: ApiErrorCode.NotFound,
    });
    await expect(service.approve('nope', ACTOR)).rejects.toMatchObject({
      code: ApiErrorCode.NotFound,
    });
  });
});
