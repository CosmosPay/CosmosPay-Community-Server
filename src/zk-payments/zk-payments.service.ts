import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, ZkPayment } from '@generated/prisma/client';
import { CHAIN_ADDRESS_RULES } from '@/chains/chain-address';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import {
  merchantFeeRecord,
  type MerchantFeeTerms,
  readMerchantFeeRecord,
  resolveMerchantFee,
  sameMerchantFee,
} from '@/common/merchant-fee/merchant-fee';
import { page, type Page } from '@/common/pagination';
import { isUniqueViolation } from '@/common/prisma-errors';
import { project } from '@/common/projection';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { resolveNetwork } from '@/common/stellar-network';
import type { AppConfig, ZkNetworkConfig } from '@/config/configuration';
import { PrismaService } from '@/prisma/prisma.service';
import { resolveIdempotencyKey } from '@/stellar/stellar-operation-policy';
import { requireStellarAmount } from '@/stellar/stellar-amount';
import { STELLAR_DECIMALS } from '@/stellar/stellar.constants';
import { ConfidentialSdk } from '@/zk-payments/confidential-sdk';
import type { CreateZkPaymentDto } from '@/zk-payments/dto/create-zk-payment.dto';
import type { QueryZkPaymentsDto } from '@/zk-payments/dto/query-zk-payments.dto';
import type {
  ZkPaymentEntity,
  ZkPaymentsConfigEntity,
} from '@/zk-payments/entities/zk-payment.entity';
import { splitZkPayment } from '@/zk-payments/zk-payment-fee';
import {
  effectiveZkStatus,
  zkStatusFilter,
} from '@/zk-payments/zk-payment-status';
import { ZkNetworksService } from '@/zk-payments/zk-networks.service';
import {
  ZK_PAYMENT_AUDITOR_ID,
  ZK_PAYMENT_DEFAULT_EXPIRES_IN_MINUTES,
  ZK_PAYMENT_FEE_BPS,
  ZK_PAYMENT_GENERATED_KEY_PREFIX,
} from '@/zk-payments/zk-payments.constants';

/**
 * The columns a private payment leaves this service with, for its owner: every
 * field `ZkPaymentEntity` documents. An allowlist, so `consumerId` never
 * leaves, including on a create replay under the shared public key.
 */
export const ZK_PAYMENT_PUBLIC_SELECT = {
  id: true,
  status: true,
  network: true,
  tokenContract: true,
  amount: true,
  netAmount: true,
  feeAmount: true,
  feeBps: true,
  recipient: true,
  feeAccount: true,
  payer: true,
  paymentTxHash: true,
  feeTxHash: true,
  merchantFee: true,
  merchantFeeTxHash: true,
  description: true,
  idempotencyKey: true,
  expiresAt: true,
  settledAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.ZkPaymentSelect;

type ZkPaymentRow = Prisma.ZkPaymentGetPayload<{
  select: typeof ZK_PAYMENT_PUBLIC_SELECT;
}>;

/** A row as its owner reads it: the status as it reads now, the merchant fee read back. */
export function toZkPaymentView(row: ZkPaymentRow, now: Date): ZkPaymentEntity {
  return {
    ...row,
    status: effectiveZkStatus(row, now),
    merchantFee: readMerchantFeeRecord(row.merchantFee),
  };
}

/** What a create is compared on when its idempotency key is already taken. */
interface ZkPaymentTerms {
  network: string;
  amount: string;
  recipient: string;
  description: string | null;
  merchantFee: MerchantFeeTerms | null;
}

/** The asset a private payment and its merchant fee are paid in. */
const ZK_PAYMENT_ASSET = 'XLM';

/**
 * Private payments as their owner (the merchant's API key) sees them: the network's
 * setup, the idempotent create, and the reads. Settlement is the anonymous
 * checkout's, in `ZkCheckoutService`.
 */
@Injectable()
export class ZkPaymentsService {
  private readonly logger = new Logger(ZkPaymentsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly networks: ZkNetworksService,
    private readonly sdk: ConfidentialSdk,
  ) {}

  /** The caller's network, as the dashboard sets up a wallet for it. */
  getConfig(consumer: GatewayConsumer): ZkPaymentsConfigEntity {
    return this.networks.configFor(resolveNetwork(this.config, consumer));
  }

  /**
   * Creates a private payment on the caller's network. The recipient must already
   * hold a confidential account on the token under auditor 0: a transfer to
   * anyone else would be refused on-chain, after the payer had spent a proof.
   *
   * Idempotent per consumer on the key (header first, then body, else one is
   * minted). A replay returns the stored payment only when the request is the
   * same payment; under the shared public key every anonymous caller is one
   * consumer, so a matching key alone must not hand out someone else's row.
   */
  async create(
    consumer: GatewayConsumer,
    dto: CreateZkPaymentDto,
    headerIdempotencyKey?: string,
  ): Promise<ZkPaymentEntity> {
    const network = resolveNetwork(this.config, consumer);
    const zk = this.networks.require(network);

    const merchant = resolveMerchantFee(
      dto.merchantFee,
      STELLAR_DECIMALS,
      CHAIN_ADDRESS_RULES.stellar,
    );
    requireStellarAmount(dto.amount);
    const split = splitZkPayment(dto.amount, ZK_PAYMENT_FEE_BPS, merchant);
    if (!split) {
      throw ApiError.badRequest(
        ApiErrorCode.InvalidAmount,
        merchant
          ? 'The amount is too small: after the 0.18% commission (at least ' +
              'one stroop) and the merchant fee the merchant would receive nothing.'
          : 'The amount is too small: after the 0.18% commission (at least one ' +
              'stroop) the merchant would receive nothing.',
      );
    }
    if (dto.recipient === zk.feeAccount) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        "recipient cannot be Cosmos Pay's fee account.",
      );
    }
    if (
      merchant &&
      (merchant.wallet === dto.recipient || merchant.wallet === zk.feeAccount)
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        "merchantFee.wallet must be another account than the recipient and Cosmos Pay's fee account.",
      );
    }

    const local = await this.consumers.resolve(consumer);
    const idempotencyKey =
      resolveIdempotencyKey(headerIdempotencyKey, dto.idempotencyKey) ??
      `${ZK_PAYMENT_GENERATED_KEY_PREFIX}${randomBytes(16).toString('hex')}`;
    const terms: ZkPaymentTerms = {
      network,
      amount: split.amount,
      recipient: dto.recipient,
      description: dto.description ?? null,
      merchantFee: merchant,
    };

    const existing = await this.findByKey(local.id, idempotencyKey);
    if (existing) return this.replay(existing, terms);

    await this.assertRegistered(zk, dto.recipient, 'recipient');
    // A confidential transfer to an account the token does not know is refused
    // on-chain, after the payer spent a proof on it: the merchant fee's wallet
    // is held to the recipient's rule.
    if (merchant) {
      await this.assertRegistered(zk, merchant.wallet, 'merchantFee.wallet');
    }

    const minutes =
      dto.expiresInMinutes ?? ZK_PAYMENT_DEFAULT_EXPIRES_IN_MINUTES;
    let row: ZkPayment;
    try {
      row = await this.prisma.zkPayment.create({
        data: {
          consumerId: local.id,
          network,
          tokenContract: zk.token,
          amount: split.amount,
          netAmount: split.netAmount,
          feeAmount: split.feeAmount,
          feeBps: ZK_PAYMENT_FEE_BPS,
          recipient: dto.recipient,
          feeAccount: zk.feeAccount,
          ...(merchant
            ? {
                merchantFee: {
                  ...merchantFeeRecord(
                    merchant,
                    split.merchantFeeStroops,
                    STELLAR_DECIMALS,
                    ZK_PAYMENT_ASSET,
                  ),
                },
              }
            : {}),
          description: dto.description ?? null,
          idempotencyKey,
          expiresAt: new Date(Date.now() + minutes * 60_000),
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // A concurrent create with the same key won: held to the same replay rule.
      return this.replay(await this.findByKey(local.id, idempotencyKey), terms);
    }

    this.logger.log(
      `Created private payment ${row.id}: ${split.amount} XLM (net ${split.netAmount}, ` +
        `fee ${split.feeAmount}` +
        (merchant ? `, merchant fee to ${merchant.wallet}` : '') +
        `) -> ${dto.recipient} (consumer=${consumer.username}, network=${network})`,
    );
    return toZkPaymentView(project(row, ZK_PAYMENT_PUBLIC_SELECT), new Date());
  }

  /** The consumer's payments, newest first, filtered by status as it reads now. */
  async findAll(
    consumer: GatewayConsumer,
    query: QueryZkPaymentsDto,
  ): Promise<Page<ZkPaymentEntity>> {
    const now = new Date();
    const where: Prisma.ZkPaymentWhereInput = {
      consumer: { apisixUsername: consumer.username },
      // Only the network this key targets (`resolveNetwork`): a production key never lists a
      // test-network row, nor a sandbox key a mainnet one.
      network: resolveNetwork(this.config, consumer),
      ...(query.status ? zkStatusFilter(query.status, now) : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.zkPayment.findMany({
        where,
        take: query.take,
        skip: query.skip,
        orderBy: { createdAt: 'desc' },
        select: ZK_PAYMENT_PUBLIC_SELECT,
      }),
      this.prisma.zkPayment.count({ where }),
    ]);
    return page(
      rows.map((row) => toZkPaymentView(row, now)),
      total,
      query,
    );
  }

  /**
   * One of the consumer's payments, on the network its key targets. Someone
   * else's, or one on the other network, is the same 404 as none.
   */
  async findOne(
    consumer: GatewayConsumer,
    id: string,
  ): Promise<ZkPaymentEntity> {
    const row = await this.prisma.zkPayment.findFirst({
      where: this.ownedWhere(consumer, id),
      select: ZK_PAYMENT_PUBLIC_SELECT,
    });
    if (!row) throw ApiError.notFound(`Private payment ${id} not found`);
    return toZkPaymentView(row, new Date());
  }

  /**
   * The one filter a by-id read of a payment goes through: the calling consumer
   * AND the network its key targets, as the list filters. A production key used to
   * read its own account's test-network payments by id (and a sandbox key its
   * mainnet ones), because this lookup filtered by consumer only.
   */
  private ownedWhere(consumer: GatewayConsumer, id: string) {
    return {
      id,
      consumer: { apisixUsername: consumer.username },
      network: resolveNetwork(this.config, consumer),
    };
  }

  /**
   * `address` holds a confidential account on the token under auditor 0, or the
   * request is refused before anything is stored: `field` names it.
   */
  private async assertRegistered(
    zk: ZkNetworkConfig,
    address: string,
    field: 'recipient' | 'merchantFee.wallet',
  ): Promise<void> {
    const account = await this.sdk.account(zk, address);
    if (!account.registered || account.auditorId !== ZK_PAYMENT_AUDITOR_ID) {
      throw ApiError.badRequest(
        ApiErrorCode.RecipientNotRegistered,
        `The ${field === 'recipient' ? 'recipient' : "merchant fee's wallet"} ` +
          `${address} is not registered on Cosmos Pay's ` +
          'confidential token. Register it with the wallet first, under ' +
          `auditor id ${ZK_PAYMENT_AUDITOR_ID}.`,
      );
    }
  }

  private findByKey(consumerId: string, idempotencyKey: string) {
    return this.prisma.zkPayment.findUnique({
      where: { consumerId_idempotencyKey: { consumerId, idempotencyKey } },
      select: ZK_PAYMENT_PUBLIC_SELECT,
    });
  }

  /**
   * The stored payment when the request describes the same one, else 409.
   * `expiresInMinutes` is not compared: a retry a minute later asks for the
   * same lifetime and would compute another instant.
   */
  private replay(
    stored: ZkPaymentRow | null,
    terms: ZkPaymentTerms,
  ): ZkPaymentEntity {
    if (!stored) {
      throw ApiError.conflict(
        ApiErrorCode.OperationInFlight,
        'A concurrent request for this idempotency key changed it while this ' +
          'one was being created. Retry the request.',
      );
    }
    const same =
      stored.network === terms.network &&
      stored.amount === terms.amount &&
      stored.recipient === terms.recipient &&
      stored.description === terms.description &&
      sameMerchantFee(stored.merchantFee, terms.merchantFee, STELLAR_DECIMALS);
    if (!same) {
      // Names nothing about the stored payment: under the shared public key it
      // may be another caller's.
      throw ApiError.conflict(
        ApiErrorCode.IdempotencyConflict,
        'A private payment with this idempotency key already exists for a ' +
          'different request. Retry with the original request unchanged, or ' +
          'use a new key.',
      );
    }
    return toZkPaymentView(stored, new Date());
  }
}
