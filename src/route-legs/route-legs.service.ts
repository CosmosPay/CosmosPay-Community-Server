import { Injectable, Logger } from '@nestjs/common';
import type { CrossChainSwap, RouteLeg } from '@generated/prisma/client';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { isUniqueViolation } from '@/common/prisma-errors';
import { PublicRecordTokens } from '@/common/public-record-token';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { RouteAfterDto } from '@/route-legs/dto/route-after.dto';
import type {
  RouteAnchorKind,
  RouteLegKind,
} from '@/route-legs/route-legs.constants';
import {
  anchorKindRefusal,
  crossChainAnchorRefusal,
  deliveryRefusal,
  siblingRefusal,
  swapAnchorRefusal,
  type RouteLegRequest,
} from '@/route-legs/route-legs';

/** A leg cleared to charge no commission, claimed once it is built ({@link RouteLegsService.claim}). */
export interface RouteLegWaiver {
  consumerId: string;
  anchorKind: RouteAnchorKind;
  anchorId: string;
  legKind: RouteLegKind;
  source: string | null;
  /** The address the USDT0 bridge pays; null for the other legs. */
  recipient: string | null;
  /** For a cross-chain anchor: the most the bridge may deliver. */
  deliversAtMost: Pick<CrossChainSwap, 'amountIn'> | null;
}

/** What was built for a waived leg. */
export interface BuiltRouteLeg {
  /** The built transaction's sequence number (the bridges); null for a cross-chain swap. */
  sequence: string | null;
  /** The transaction hash, or the cross-chain swap's deposit address. */
  legRef: string;
  /** What the USDT0 bridge delivers, when it continues a cross-chain swap. */
  received?: string;
}

/**
 * Chained routes charge the plan commission once: a later leg names the leg
 * that paid (`routeAfter`), this service checks it continues it and records
 * the claim, one per anchor and kind of leg (`route_leg`).
 *
 * The anchor is read by consumer and network like every by-id read, and on the
 * shared public key only with its record token: an id is not a secret there.
 * Its rows are read, never written (they are the swaps' and cross-chain
 * swaps'); this service writes only `route_leg`.
 *
 * A leg that does not qualify is refused (`route_leg_refused`), never charged
 * instead: the caller priced the route with one commission and its wallet
 * holds the transaction to that.
 */
@Injectable()
export class RouteLegsService {
  private readonly logger = new Logger(RouteLegsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly recordTokens: PublicRecordTokens,
  ) {}

  /**
   * Checks that `leg` continues the leg `after` names, before anything is
   * priced or built; throws `route_leg_refused` when it does not, 400 or 409
   * when another leg of the kind already continued it.
   */
  async verify(
    consumer: GatewayConsumer,
    after: RouteAfterDto,
    leg: RouteLegRequest,
    now: Date = new Date(),
  ): Promise<RouteLegWaiver> {
    const kindRefusal = anchorKindRefusal(leg.kind, after.kind);
    if (kindRefusal) throw this.refused(kindRefusal);
    const notFound = this.refused(
      `routeAfter names no ${after.kind === 'swap' ? 'swap' : 'cross-chain swap'} of this account.`,
    );
    // The shared public key reaches a record only with its token, and a wrong
    // one reads as a missing record.
    if (
      !this.recordTokens.admits(
        consumer,
        after.kind,
        after.id,
        after.recordToken,
      )
    ) {
      throw notFound;
    }
    const consumerId = await this.consumers.resolveId(consumer);
    // Both bridges and the cross-chain route run on mainnet only.
    const owned = { id: after.id, consumerId, network: 'public' };

    let deliversAtMost: RouteLegWaiver['deliversAtMost'] = null;
    if (after.kind === 'swap') {
      const swap = await this.prisma.swap.findFirst({
        where: owned,
        select: {
          status: true,
          destination: true,
          destAsset: true,
          destAssetIssuer: true,
          destEstimated: true,
          feeAmount: true,
          createdAt: true,
        },
      });
      if (!swap) throw notFound;
      const refusal = swapAnchorRefusal(swap, leg, now);
      if (refusal) throw this.refused(refusal);
    } else {
      const swap = await this.prisma.crossChainSwap.findFirst({
        where: owned,
        select: {
          status: true,
          originChain: true,
          depositAddress: true,
          depositMemo: true,
          amountIn: true,
          feeAmount: true,
          expiresAt: true,
          createdAt: true,
        },
      });
      if (!swap) throw notFound;
      const refusal = crossChainAnchorRefusal(swap, leg, now);
      if (refusal) throw this.refused(refusal);
      deliversAtMost = { amountIn: swap.amountIn };
    }

    const waiver: RouteLegWaiver = {
      consumerId,
      anchorKind: after.kind,
      anchorId: after.id,
      legKind: leg.kind,
      source: leg.source,
      recipient: leg.delivery?.recipient ?? null,
      deliversAtMost,
    };
    // Refused before the leg is priced when a claim already rules it out: a
    // cross-chain swap is never rebuilt, a bridge only by the same account.
    const claimed = await this.claimOf(waiver);
    if (claimed && (leg.source === null || claimed.source !== leg.source)) {
      throw this.taken();
    }
    await this.assertOneRoute(waiver);
    return waiver;
  }

  /**
   * Records that the built leg continued its anchor. A bridge rebuilt on the
   * SAME account and sequence number replaces the earlier claim: both
   * transactions spend that sequence, so only one can reach the ledger, and a
   * signature that failed can be tried again. Anything else already claimed is
   * a 409.
   */
  async claim(waiver: RouteLegWaiver, built: BuiltRouteLeg): Promise<void> {
    if (waiver.deliversAtMost && built.received !== undefined) {
      const refusal = deliveryRefusal(built.received, waiver.deliversAtMost);
      if (refusal) throw this.refused(refusal);
    }
    await this.assertOneRoute(waiver);
    let created = false;
    try {
      await this.prisma.routeLeg.create({
        data: {
          consumerId: waiver.consumerId,
          anchorKind: waiver.anchorKind,
          anchorId: waiver.anchorId,
          legKind: waiver.legKind,
          source: waiver.source,
          sequence: built.sequence,
          legRef: built.legRef,
        },
      });
      created = true;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const rebuilt =
        built.sequence !== null &&
        waiver.source !== null &&
        (await this.prisma.routeLeg.updateMany({
          where: {
            anchorKind: waiver.anchorKind,
            anchorId: waiver.anchorId,
            legKind: waiver.legKind,
            source: waiver.source,
            sequence: built.sequence,
          },
          data: { legRef: built.legRef },
        }));
      if (!rebuilt || rebuilt.count === 0) throw this.taken();
    }
    // Two legs of one swap claimed at the same moment both passed the check
    // above; whichever checks last sees the other's row, so at least one of
    // them steps back and the pair never stands unbound.
    if (created) {
      try {
        await this.assertOneRoute(waiver);
      } catch (err) {
        await this.prisma.routeLeg.deleteMany({
          where: {
            anchorKind: waiver.anchorKind,
            anchorId: waiver.anchorId,
            legKind: waiver.legKind,
            legRef: built.legRef,
          },
        });
        throw err;
      }
    }
    this.logger.log(
      `Waived the commission of a ${waiver.legKind} leg (${built.legRef}): ` +
        `${waiver.anchorKind} ${waiver.anchorId} paid the route's`,
    );
  }

  /**
   * The relay's bridge and its last leg, both waived after one swap, must be
   * one route ({@link siblingRefusal}); a 409 otherwise.
   */
  private async assertOneRoute(waiver: RouteLegWaiver): Promise<void> {
    if (waiver.anchorKind !== 'swap') return;
    const siblings = await this.prisma.routeLeg.findMany({
      where: {
        anchorKind: waiver.anchorKind,
        anchorId: waiver.anchorId,
        legKind: { not: waiver.legKind },
      },
      select: { legKind: true, legRef: true },
    });
    const refusal = siblingRefusal(waiver.legKind, waiver.recipient, siblings);
    if (refusal) {
      throw ApiError.conflict(ApiErrorCode.RouteLegRefused, refusal);
    }
  }

  private claimOf(waiver: RouteLegWaiver): Promise<RouteLeg | null> {
    return this.prisma.routeLeg.findUnique({
      where: {
        anchorKind_anchorId_legKind: {
          anchorKind: waiver.anchorKind,
          anchorId: waiver.anchorId,
          legKind: waiver.legKind,
        },
      },
    });
  }

  private refused(message: string): ApiError {
    return ApiError.badRequest(ApiErrorCode.RouteLegRefused, message);
  }

  private taken(): ApiError {
    return ApiError.conflict(
      ApiErrorCode.RouteLegRefused,
      'Another leg of this kind already continued the leg routeAfter names: a route charges its commission once.',
    );
  }
}
