import { Injectable } from '@nestjs/common';
import {
  WalletAppMode,
  WalletAppReview,
  type Prisma,
} from '@generated/prisma/client';
import type { AdminPrincipal } from '@/admin/admin-auth';
import { adminSkip, adminTake } from '@/admin/admin-list';
import { recordAuditInTransaction, toAuditEntry } from '@/audit/audit-writer';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { PrismaService } from '@/prisma/prisma.service';
import {
  isWalletAppId,
  knownChains,
  knownMethods,
} from '@/wallet-apps/wallet-app-rules';
import type { WalletAppReviewWire } from '@/wallet-apps/wallet-apps.constants';

const RESOURCE = 'wallet_app';

/** A shared app as the review queue shows it: everything Cosmos decides on. */
const REVIEW_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  logoUrl: true,
  allowedOrigins: true,
  returnUrls: true,
  methods: true,
  chains: true,
  status: true,
  review: true,
  reviewRequest: true,
  reviewNote: true,
  reviewedAt: true,
  reviewedBy: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.WalletAppSelect;

type ReviewRow = Prisma.WalletAppGetPayload<{ select: typeof REVIEW_SELECT }>;

function toReviewWire(row: ReviewRow) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    logoUrl: row.logoUrl,
    allowedOrigins: row.allowedOrigins,
    returnUrls: row.returnUrls,
    methods: knownMethods(row.methods),
    chains: knownChains(row.chains),
    status: row.status.toLowerCase(),
    review: {
      status: (row.review ?? WalletAppReview.PENDING).toLowerCase(),
      request: row.reviewRequest,
      note: row.reviewNote,
      reviewedAt: row.reviewedAt,
      reviewedBy: row.reviewedBy,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Cosmos's side of shared apps: the queue of requests, and the decision on each
 * (product owner, 2026-12-06: "shared apps must be approved by us"). Behind the
 * core's console-only `AdminGuard`; every decision is written to the admin audit
 * trail in the same transaction as the change, with the console account that
 * made it.
 *
 * An approval can be taken back: rejecting an approved app stops its sign-in at
 * once, with the reason, and the developer can ask again.
 */
@Injectable()
export class WalletAppsAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async list(opts: {
    review?: WalletAppReviewWire;
    take?: number;
    skip?: number;
  }) {
    const shared = { mode: WalletAppMode.SHARED };
    const where: Prisma.WalletAppWhereInput = {
      ...shared,
      ...(opts.review
        ? { review: opts.review.toUpperCase() as WalletAppReview }
        : {}),
    };
    const take = adminTake(opts.take);
    const skip = adminSkip(opts.skip);
    const [rows, total, grouped] = await Promise.all([
      this.prisma.walletApp.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take,
        skip,
        select: REVIEW_SELECT,
      }),
      this.prisma.walletApp.count({ where }),
      this.prisma.walletApp.groupBy({
        by: ['review'],
        where: shared,
        _count: { _all: true },
      }),
    ]);
    const counts = { pending: 0, approved: 0, rejected: 0 };
    for (const g of grouped) {
      const key = (g.review ?? WalletAppReview.PENDING).toLowerCase();
      counts[key as keyof typeof counts] += g._count._all;
    }
    return { data: rows.map(toReviewWire), total, take, skip, counts };
  }

  /**
   * A shared app by id, or the 404 of a missing one; a 409 when it changed since
   * the reviewer read it.
   */
  private async shared(id: string, expectedUpdatedAt?: string) {
    const app = isWalletAppId(id)
      ? await this.prisma.walletApp.findUnique({
          where: { id },
          select: REVIEW_SELECT,
        })
      : null;
    if (!app || app.review === null) {
      throw ApiError.notFound('Shared wallet app not found');
    }
    if (
      expectedUpdatedAt !== undefined &&
      Date.parse(expectedUpdatedAt) !== app.updatedAt.getTime()
    ) {
      throw this.changed();
    }
    return app;
  }

  private changed(): ApiError {
    return ApiError.conflict(
      ApiErrorCode.ValidationFailed,
      'The app changed while it was being reviewed; read it again and decide on what it is now.',
    );
  }

  /** Approve a shared app: it may sign people in with their Cosmos Pay Wallet. */
  async approve(id: string, actor: AdminPrincipal, expectedUpdatedAt?: string) {
    const app = await this.shared(id, expectedUpdatedAt);
    if (app.review === WalletAppReview.APPROVED) {
      throw ApiError.conflict(
        ApiErrorCode.ValidationFailed,
        'This app is approved already.',
      );
    }
    return this.decide(app, WalletAppReview.APPROVED, null, actor);
  }

  /** Reject a shared app, or take an approval back, with the reason. */
  async reject(
    id: string,
    note: string,
    actor: AdminPrincipal,
    expectedUpdatedAt?: string,
  ) {
    const app = await this.shared(id, expectedUpdatedAt);
    if (app.review === WalletAppReview.REJECTED) {
      throw ApiError.conflict(
        ApiErrorCode.ValidationFailed,
        'This app is rejected already.',
      );
    }
    return this.decide(app, WalletAppReview.REJECTED, note.trim(), actor);
  }

  private decide(
    app: ReviewRow,
    review: WalletAppReview,
    note: string | null,
    actor: AdminPrincipal,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Only from the state this decision was made on: a developer who edited
      // the app or asked again meanwhile gets it looked at again.
      const claimed = await tx.walletApp.updateMany({
        where: {
          id: app.id,
          review: app.review,
          updatedAt: app.updatedAt,
        },
        data: {
          review,
          reviewNote: note,
          reviewedAt: new Date(),
          reviewedBy: actor.id,
        },
      });
      if (claimed.count === 0) throw this.changed();
      await recordAuditInTransaction(
        tx,
        toAuditEntry(
          actor,
          review === WalletAppReview.APPROVED
            ? 'walletApps.approve'
            : 'walletApps.reject',
          RESOURCE,
          app.id,
          {
            organizationId: app.organizationId,
            from: app.review,
            ...(note ? { note } : {}),
          },
        ),
      );
      const row = await tx.walletApp.findUniqueOrThrow({
        where: { id: app.id },
        select: REVIEW_SELECT,
      });
      return toReviewWire(row);
    });
  }
}
