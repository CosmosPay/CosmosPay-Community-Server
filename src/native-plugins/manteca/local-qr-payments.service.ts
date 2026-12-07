import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { page, type Page } from '@/common/pagination';
import { isUniqueViolation } from '@/common/prisma-errors';
import { PublicRecordTokens } from '@/common/public-record-token';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { resolveNetwork } from '@/common/stellar-network';
import { UpstreamStatusError } from '@/common/upstream-http';
import type { AppConfig, StellarNetwork } from '@/config/configuration';
import {
  addDecimals,
  decimalString,
  isPositive,
} from '@/native-plugins/manteca/local-decimal';
import {
  destinationHash,
  lockDeadline,
  qrRefusal,
  qrStatusOf,
  readLock,
  refundAmount,
  refundSyntheticId,
  toQrPaymentView,
  type QrPaymentRow,
  type QrPaymentView,
} from '@/native-plugins/manteca/local-qr';
import {
  depositAddressOf,
  networkProblem,
  rampStatusOf,
  readSynthetic,
  type SyntheticSnapshot,
} from '@/native-plugins/manteca/local-ramp';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import { mantecaPrefixOf } from '@/native-plugins/manteca/manteca-config';
import { MantecaClient } from '@/native-plugins/manteca/manteca.client';
import {
  MANTECA_PROVIDER,
  QR_COUNTRIES,
  QR_FINAL_STATUSES,
  RAMP_REFRESH_MS,
  type QrCountry,
  type RampAsset,
  type RampCryptoNetwork,
} from '@/native-plugins/manteca/manteca.constants';
import { PrismaService } from '@/prisma/prisma.service';

/** What previewing a QR takes, once it passed the DTO. */
export interface PreviewQrInput {
  /** The QR payload, PIX key, Bre-B key, phone or alias. */
  destination: string;
  /** The stablecoin it is paid with. */
  asset: RampAsset;
  /** The network the stablecoin is sent from when the payment waits for it. */
  network: RampCryptoNetwork;
  /** Local money, for a destination without an amount of its own. */
  amount?: string;
  country?: QrCountry;
  /** A Peruvian phone: `YAPE` or `PLIN`. */
  phoneNetwork?: string;
}

/** The columns every use of a QR payment loads. */
const QR_SELECT = {
  id: true,
  consumerId: true,
  network: true,
  rail: true,
  asset: true,
  fundingNetwork: true,
  recipientName: true,
  recipientIdHint: true,
  localCurrency: true,
  localAmount: true,
  assetAmount: true,
  price: true,
  lockCode: true,
  lockExpiresAt: true,
  syntheticId: true,
  status: true,
  depositAddress: true,
  refundedAmount: true,
  errorCodes: true,
  providerUpdatedAt: true,
  checkedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const UNAVAILABLE = 'Local payments are not available on this deployment.';

/**
 * Paying a merchant's local QR or payment key (QR 3.0, PIX, Bre-B, Yape,
 * Plin, Paraguayan and Bolivian QR) in local money, from the person's
 * stablecoin, through the regional payments partner.
 *
 * Two steps, as the partner works: a preview locks the payment (the partner
 * decodes the destination and prices it; the merchant's name and the amount
 * are shown to the payer), then paying it runs one synthetic operation. The
 * payment is debited from the person's balance at the partner in the
 * stablecoin; where the partner's company setup has the payment wait for a
 * deposit, it reads `awaiting_deposit` with the person's deposit address on
 * the network they chose, and the wallet sends the stablecoin there. The
 * wallet stays the one holding the money until that moment.
 *
 * Only a verified person pays, for themselves. One payment belongs to one
 * consumer and one network; another's is the 404 of a missing one. The
 * shared public key holds none (`403 account_required`).
 */
@Injectable()
export class LocalQrPaymentsService {
  private readonly logger = new Logger(LocalQrPaymentsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly recordTokens: PublicRecordTokens,
    private readonly verifications: LocalVerificationService,
    private readonly client: MantecaClient,
  ) {}

  /** Decodes and prices a QR or key, and keeps the preview to pay it. */
  async preview(
    consumer: GatewayConsumer,
    input: PreviewQrInput,
  ): Promise<QrPaymentView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    const problem = networkProblem('sell', input.asset, input.network);
    if (problem) {
      throw ApiError.badRequest(ApiErrorCode.ValidationFailed, problem);
    }
    if (input.amount !== undefined && !isPositive(input.amount)) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'amount must be greater than zero',
      );
    }
    const consumerId = await this.consumers.resolveId(consumer);
    const userNumber = await this.verifications.operatingUser(
      consumerId,
      network,
    );

    let record: Record<string, unknown>;
    try {
      record = await this.client.paymentLock(network, {
        userAnyId: userNumber,
        paymentDestination: input.destination,
        against: input.asset,
        ...(input.amount ? { amount: decimalString(input.amount)! } : {}),
        ...(input.country ? { country: QR_COUNTRIES[input.country] } : {}),
        ...(input.phoneNetwork ? { network: input.phoneNetwork } : {}),
      });
    } catch (error) {
      throw error instanceof UpstreamStatusError ? qrRefusal(error) : error;
    }
    const lock = readLock(record);
    if (!lock.code) {
      throw ApiError.unprocessable(
        ApiErrorCode.AmountRequired,
        'This QR has no amount of its own: preview it again with amount.',
      );
    }
    const now = new Date();
    const row = await this.prisma.localPaymentsQrPayment.create({
      data: {
        consumerId,
        network,
        destinationHash: destinationHash(input.destination),
        rail: lock.rail,
        asset: input.asset,
        fundingNetwork: input.network,
        recipientName: lock.recipientName,
        recipientIdHint: lock.recipientIdHint,
        localCurrency: lock.localCurrency,
        localAmount: lock.localAmount,
        assetAmount: lock.assetAmount,
        price: lock.price,
        lockCode: lock.code,
        lockExpiresAt: lockDeadline(lock, now),
      },
      select: QR_SELECT,
    });
    return toQrPaymentView(row, now);
  }

  /**
   * Pays a preview. Once: a payment already under way answers as it stands.
   * A preview past its lock is `409 payment_lock_expired` (preview it again).
   */
  async pay(consumer: GatewayConsumer, id: string): Promise<QrPaymentView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.owned(consumerId, network, id);
    const now = new Date();
    if (row.status !== 'previewed') {
      return toQrPaymentView(await this.refreshed(network, row, false), now);
    }
    if (qrStatusOf(row, now) === 'expired') throw this.expired();

    // One payer of a preview: the first call moves it to `creating`, a
    // second concurrent one finds it moved and answers what the first did.
    const claimed = await this.prisma.localPaymentsQrPayment.updateMany({
      where: { id: row.id, status: 'previewed', lockExpiresAt: { gt: now } },
      data: { status: 'creating' },
    });
    if (claimed.count === 0) {
      const current = await this.owned(consumerId, network, id);
      if (current.status === 'previewed') throw this.expired();
      return toQrPaymentView(current, now);
    }
    const creating = { ...row, status: 'creating' };

    let snapshot: SyntheticSnapshot;
    try {
      snapshot = readSynthetic(
        await this.client.qrPayment(network, {
          qrCode: row.lockCode,
          externalId: row.id,
        }),
      );
    } catch (error) {
      // No answer is not a refusal: the row stays `creating` and a read
      // finds the payment by its id there.
      if (!(error instanceof UpstreamStatusError)) throw error;
      if (error.status === 409 && error.mentions('SYNTHETIC_EXISTS')) {
        return toQrPaymentView(
          await this.refreshed(network, creating, true),
          new Date(),
        );
      }
      await this.prisma.localPaymentsQrPayment.update({
        where: { id: row.id },
        data: { status: 'cancelled' },
      });
      throw qrRefusal(error);
    }
    const userNumber = await this.verifications.userNumber(consumerId, network);
    return toQrPaymentView(
      await this.apply(network, creating, snapshot, userNumber),
      new Date(),
    );
  }

  /** The caller's QR payments on the key's network, newest first, as stored. */
  async list(
    consumer: GatewayConsumer,
    bounds: { take: number; skip: number },
  ): Promise<Page<QrPaymentView>> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const where = { consumerId, network };
    const [rows, total] = await Promise.all([
      this.prisma.localPaymentsQrPayment.findMany({
        where,
        select: QR_SELECT,
        orderBy: { createdAt: 'desc' },
        take: bounds.take,
        skip: bounds.skip,
      }),
      this.prisma.localPaymentsQrPayment.count({ where }),
    ]);
    const now = new Date();
    return page(
      rows.map((row) => toQrPaymentView(row, now)),
      total,
      bounds,
    );
  }

  /** One of the caller's QR payments, refreshed from the partner while it is under way. */
  async view(consumer: GatewayConsumer, id: string): Promise<QrPaymentView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.owned(consumerId, network, id);
    return toQrPaymentView(
      await this.refreshed(network, row, false),
      new Date(),
    );
  }

  /** Applies a synthetic the partner reported, when it is one of this network's QR payments and newer. */
  async applyReported(
    network: StellarNetwork,
    snapshot: SyntheticSnapshot,
  ): Promise<boolean> {
    const or = [
      ...(snapshot.id ? [{ syntheticId: snapshot.id }] : []),
      ...(snapshot.externalId ? [{ id: snapshot.externalId }] : []),
    ];
    if (or.length === 0) return false;
    const row = await this.prisma.localPaymentsQrPayment.findFirst({
      where: { network, OR: or },
      select: QR_SELECT,
    });
    if (!row || row.status === 'previewed') return false;
    if (row.syntheticId && snapshot.id && row.syntheticId !== snapshot.id) {
      this.logger.warn(
        `${MANTECA_PROVIDER} (${network}) reported synthetic ${snapshot.id} for QR payment ${row.id}, which holds ${row.syntheticId}; ignored`,
      );
      return false;
    }
    if (
      row.providerUpdatedAt &&
      snapshot.updatedAt &&
      snapshot.updatedAt < row.providerUpdatedAt
    ) {
      return false;
    }
    await this.apply(network, row, snapshot, null);
    return true;
  }

  /**
   * A refund of a QR payment (`PAYMENT_REFUND`): its amount is added to what
   * was refunded, and the payment is read back (a full refund turns it
   * `cancelled`). Each delivery is applied once: the webhook dedups by body.
   */
  async applyRefund(
    network: StellarNetwork,
    data: Record<string, unknown>,
  ): Promise<boolean> {
    const syntheticId = refundSyntheticId(data);
    if (!syntheticId) return false;
    const row = await this.prisma.localPaymentsQrPayment.findFirst({
      where: { network, syntheticId },
      select: QR_SELECT,
    });
    if (!row) return false;
    const amount = refundAmount(data);
    const updated = await this.prisma.localPaymentsQrPayment.update({
      where: { id: row.id },
      data: {
        refundedAmount: amount
          ? addDecimals(row.refundedAmount ?? '0', amount)
          : row.refundedAmount,
      },
      select: QR_SELECT,
    });
    await this.refreshed(network, updated, true);
    return true;
  }

  private async owned(
    consumerId: string,
    network: StellarNetwork,
    id: string,
  ): Promise<QrPaymentRow> {
    const row = await this.prisma.localPaymentsQrPayment.findFirst({
      where: { id, consumerId, network },
      select: QR_SELECT,
    });
    if (!row) throw ApiError.notFound('QR payment not found');
    return row;
  }

  /** Writes what the partner said of the payment's synthetic. */
  private async apply(
    network: StellarNetwork,
    row: QrPaymentRow,
    snapshot: SyntheticSnapshot,
    userNumber: string | null,
  ): Promise<QrPaymentRow> {
    const status = snapshot.status ? rampStatusOf(snapshot) : row.status;
    let depositAddress = snapshot.depositAddress ?? row.depositAddress;
    if (status === 'awaiting_deposit' && !depositAddress && userNumber) {
      try {
        depositAddress = depositAddressOf(
          await this.client.user(network, userNumber),
          row.fundingNetwork,
        );
      } catch (error) {
        this.logger.warn(
          `${MANTECA_PROVIDER} (${network}) deposit address for QR payment ${row.id} could not be read: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    try {
      return await this.prisma.localPaymentsQrPayment.update({
        where: { id: row.id },
        data: {
          syntheticId: snapshot.id ?? row.syntheticId,
          status,
          depositAddress,
          ...(snapshot.errorCodes.length > 0
            ? { errorCodes: snapshot.errorCodes }
            : {}),
          providerUpdatedAt: snapshot.updatedAt ?? row.providerUpdatedAt,
          checkedAt: new Date(),
        },
        select: QR_SELECT,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        this.logger.error(
          `${MANTECA_PROVIDER} synthetic ${snapshot.id} (${network}) is already held by another QR payment; ${row.id} left as it was`,
        );
        return row;
      }
      throw error;
    }
  }

  /** The row, refreshed while under way and last asked over 15 seconds ago (`force`: now). Never fails a read. */
  private async refreshed(
    network: StellarNetwork,
    row: QrPaymentRow,
    force: boolean,
  ): Promise<QrPaymentRow> {
    if (row.status === 'previewed') return row;
    if (QR_FINAL_STATUSES.includes(qrStatusOf(row, new Date())) && !force) {
      return row;
    }
    const last = (row.checkedAt ?? row.createdAt).getTime();
    if (!force && Date.now() - last < RAMP_REFRESH_MS) return row;
    if (!this.client.isConfigured(network)) return row;
    try {
      const record = await this.client.synthetic(
        network,
        row.syntheticId ?? row.id,
      );
      const snapshot = record ? readSynthetic(record) : null;
      if (
        !snapshot?.id ||
        (!row.syntheticId && snapshot.externalId !== row.id)
      ) {
        return await this.prisma.localPaymentsQrPayment.update({
          where: { id: row.id },
          data: { checkedAt: new Date() },
          select: QR_SELECT,
        });
      }
      const userNumber = await this.verifications.userNumber(
        row.consumerId,
        network,
      );
      return await this.apply(network, row, snapshot, userNumber);
    } catch (error) {
      this.logger.warn(
        `QR payment ${row.id} (${network}) could not be refreshed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return row;
    }
  }

  private expired(): ApiError {
    return ApiError.conflict(
      ApiErrorCode.PaymentLockExpired,
      'This preview has expired: preview the QR again to pay it.',
    );
  }

  private assertConfigured(network: StellarNetwork): void {
    if (!this.client.isConfigured(network)) {
      throw ApiError.misconfigured(
        UNAVAILABLE,
        `${mantecaPrefixOf(network)}API_KEY and ${mantecaPrefixOf(network)}WEBHOOK_SECRET must both be set`,
      );
    }
  }

  private refuseSharedKey(consumer: GatewayConsumer): void {
    if (this.recordTokens.isSharedPublicKey(consumer)) {
      throw ApiError.forbidden(
        ApiErrorCode.AccountRequired,
        'Local payments need a Cosmos Pay account: sign in to use your own API key.',
      );
    }
  }
}
