import { createHash } from 'node:crypto';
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
import { hintOf } from '@/native-plugins/manteca/local-decimal';
import {
  amountProblem,
  estimate,
  isRampAddress,
  networkProblem,
  normalizeRampAddress,
  payoutNetworkOf,
  rampStatusOf,
  rampTicker,
  readSynthetic,
  sidePrice,
  toRampView,
  type RampRow,
  type RampView,
  type SyntheticSnapshot,
} from '@/native-plugins/manteca/local-ramp';
import { mantecaRefusal } from '@/native-plugins/manteca/local-verification';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import { mantecaPrefixOf } from '@/native-plugins/manteca/manteca-config';
import {
  MantecaClient,
  type RampRequest,
} from '@/native-plugins/manteca/manteca.client';
import {
  MANTECA_PROVIDER,
  RAMP_CURRENCIES,
  RAMP_FINAL_STATUSES,
  RAMP_IDEMPOTENCY_KEY_MAX,
  RAMP_REFRESH_MS,
  type RampAmountUnit,
  type RampAsset,
  type RampCryptoNetwork,
  type RampCurrency,
  type RampSide,
  type RampStatus,
} from '@/native-plugins/manteca/manteca.constants';
import { PrismaService } from '@/prisma/prisma.service';

/** A quote's terms, once they passed the DTO. */
export interface RampQuoteInput {
  side: RampSide;
  asset: RampAsset;
  currency: RampCurrency;
  amount: string;
  amountUnit: RampAmountUnit;
}

/** What opening a ramp takes, once it passed the DTO. */
export interface OpenRampInput extends RampQuoteInput {
  network: RampCryptoNetwork;
  /** A purchase: the address the stablecoin goes to. */
  address?: string;
  /** A sale: the person's own account the local money goes to. */
  payout?: {
    address: string;
    network?: string;
    bankCode?: string;
    accountType?: string;
  };
}

/** A ramp's terms once checked: the address normalized (a purchase) or null (a sale). */
type CheckedRampTerms = Omit<OpenRampInput, 'address'> & {
  address: string | null;
};

/** A firm-looking but indicative quote: the order prices again when it runs. */
export interface RampQuoteView {
  side: RampSide;
  asset: RampAsset;
  currency: RampCurrency;
  price: string;
  fiatAmount: string;
  tokenAmount: string;
  at: Date;
}

/** The columns every use of a ramp loads. */
const RAMP_SELECT = {
  id: true,
  consumerId: true,
  network: true,
  side: true,
  asset: true,
  currency: true,
  cryptoNetwork: true,
  address: true,
  payoutNetwork: true,
  payoutHint: true,
  amountUnit: true,
  amount: true,
  requestHash: true,
  syntheticId: true,
  status: true,
  depositAddress: true,
  depositAlias: true,
  depositExpiresAt: true,
  fiatAmount: true,
  tokenAmount: true,
  price: true,
  errorCodes: true,
  providerUpdatedAt: true,
  checkedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const UNAVAILABLE = 'Local payments are not available on this deployment.';

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Purchases and sales of stablecoins for local money through the regional
 * payments partner, each one synthetic operation there (`ramp-on`, `ramp-off`)
 * that the partner runs end to end: it waits for the money, orders and pays out.
 *
 * Only a verified person operates (`LocalVerificationService.operatingUser`),
 * always for themselves: a purchase delivers to an address the caller names,
 * a sale pays out to an account the partner checks is the person's own. One
 * ramp belongs to one consumer and one network; every read is scoped by both,
 * and another's ramp is the 404 of a missing one. The shared public key holds
 * none (`403 account_required`).
 */
@Injectable()
export class LocalRampsService {
  private readonly logger = new Logger(LocalRampsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly recordTokens: PublicRecordTokens,
    private readonly verifications: LocalVerificationService,
    private readonly client: MantecaClient,
  ) {}

  /** The current price for an order, and its other side. Indicative: the order prices again when it runs. */
  async quote(
    consumer: GatewayConsumer,
    input: RampQuoteInput,
  ): Promise<RampQuoteView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    this.assertAmount(input);
    const consumerId = await this.consumers.resolveId(consumer);
    const userNumber = await this.verifications.userNumber(consumerId, network);
    let record: Record<string, unknown> | null;
    try {
      record = await this.client.price(
        network,
        rampTicker(input.asset, input.currency),
        userNumber,
      );
    } catch (error) {
      throw error instanceof UpstreamStatusError
        ? mantecaRefusal(error)
        : error;
    }
    const price = record ? sidePrice(record, input.side) : null;
    if (!price) throw this.pairUnavailable(input);
    const figures = estimate(input.side, input.amountUnit, input.amount, price);
    if (!figures) throw this.pairUnavailable(input);
    return {
      side: input.side,
      asset: input.asset,
      currency: input.currency,
      price,
      ...figures,
      at: new Date(),
    };
  }

  /**
   * Opens a ramp: a row first (its id is the synthetic's `externalId`), then
   * the partner's synthetic. The same `Idempotency-Key` with the same terms
   * answers the ramp it opened; with other terms it is `409 idempotency_conflict`.
   */
  async open(
    consumer: GatewayConsumer,
    input: OpenRampInput,
    idempotencyKey: string | null,
  ): Promise<RampView> {
    this.refuseSharedKey(consumer);
    if (idempotencyKey && idempotencyKey.length > RAMP_IDEMPOTENCY_KEY_MAX) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `Idempotency-Key must be at most ${RAMP_IDEMPOTENCY_KEY_MAX} characters`,
      );
    }
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    const terms = this.checkTerms(input);
    const consumerId = await this.consumers.resolveId(consumer);
    const requestHash = hashTerms(terms);

    if (idempotencyKey) {
      const replay = await this.byKey(consumerId, network, idempotencyKey);
      if (replay) return this.replay(network, replay, requestHash);
    }
    const userNumber = await this.verifications.operatingUser(
      consumerId,
      network,
    );

    let row: RampRow;
    try {
      row = await this.prisma.localPaymentsRamp.create({
        data: {
          consumerId,
          network,
          side: terms.side,
          asset: terms.asset,
          currency: terms.currency,
          cryptoNetwork: terms.network,
          address: terms.address,
          payoutNetwork: terms.payout?.network ?? null,
          payoutHint: terms.payout ? hintOf(terms.payout.address) : null,
          amountUnit: terms.amountUnit,
          amount: terms.amount,
          idempotencyKey,
          requestHash,
        },
        select: RAMP_SELECT,
      });
    } catch (error) {
      if (idempotencyKey && isUniqueViolation(error)) {
        const replay = await this.byKey(consumerId, network, idempotencyKey);
        if (replay) return this.replay(network, replay, requestHash);
      }
      throw error;
    }

    const request = rampRequest(userNumber, row.id, terms);
    let snapshot: SyntheticSnapshot;
    try {
      const answer =
        terms.side === 'buy'
          ? await this.client.rampOn(network, request)
          : await this.client.rampOff(network, request);
      snapshot = readSynthetic(answer);
    } catch (error) {
      // No answer is not a refusal: the partner may have created it. The
      // row stays `creating` and a read finds the synthetic by its id.
      if (!(error instanceof UpstreamStatusError)) throw error;
      if (error.status === 409 && error.mentions('SYNTHETIC_EXISTS')) {
        return toRampView(await this.refreshed(network, row, true));
      }
      await this.release(row.id);
      throw mantecaRefusal(
        error,
        'The regional payments partner refused this order: check the amount, the network and the account.',
      );
    }
    return toRampView(await this.apply(network, row, snapshot, userNumber));
  }

  /** The caller's ramps on the key's network, newest first. Rows as stored: a list never calls the partner. */
  async list(
    consumer: GatewayConsumer,
    bounds: { take: number; skip: number },
  ): Promise<Page<RampView>> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const where = { consumerId, network };
    const [rows, total] = await Promise.all([
      this.prisma.localPaymentsRamp.findMany({
        where,
        select: RAMP_SELECT,
        orderBy: { createdAt: 'desc' },
        take: bounds.take,
        skip: bounds.skip,
      }),
      this.prisma.localPaymentsRamp.count({ where }),
    ]);
    return page(rows.map(toRampView), total, bounds);
  }

  /** One of the caller's ramps, refreshed from the partner while open (at most every 15 seconds). */
  async view(consumer: GatewayConsumer, id: string): Promise<RampView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.prisma.localPaymentsRamp.findFirst({
      where: { id, consumerId, network },
      select: RAMP_SELECT,
    });
    if (!row) throw ApiError.notFound('Ramp not found');
    return toRampView(await this.refreshed(network, row, false));
  }

  /**
   * Applies a synthetic the partner reported in a webhook, unless it is older
   * than what the row holds. Found by the partner's id, or by its own id (the
   * `externalId`) when the creation's answer was lost. Answers whether a ramp
   * was changed; a synthetic that is no ramp of this network changes nothing.
   */
  async applyReported(
    network: StellarNetwork,
    snapshot: SyntheticSnapshot,
  ): Promise<boolean> {
    const or = [
      ...(snapshot.id ? [{ syntheticId: snapshot.id }] : []),
      ...(snapshot.externalId ? [{ id: snapshot.externalId }] : []),
    ];
    if (or.length === 0) return false;
    const row = await this.prisma.localPaymentsRamp.findFirst({
      where: { network, OR: or },
      select: RAMP_SELECT,
    });
    if (!row) return false;
    if (row.syntheticId && snapshot.id && row.syntheticId !== snapshot.id) {
      this.logger.warn(
        `${MANTECA_PROVIDER} (${network}) reported synthetic ${snapshot.id} for ramp ${row.id}, which holds ${row.syntheticId}; ignored`,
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

  /** Validates the terms the DTO cannot: the pair, the network, the address and the payout. */
  private checkTerms(input: OpenRampInput): CheckedRampTerms {
    this.assertAmount(input);
    const problem = networkProblem(input.side, input.asset, input.network);
    if (problem) {
      throw ApiError.badRequest(ApiErrorCode.ValidationFailed, problem);
    }
    if (input.side === 'buy') {
      if (!input.address || !isRampAddress(input.network, input.address)) {
        throw ApiError.badRequest(
          ApiErrorCode.ValidationFailed,
          `address must be an account on ${input.network}`,
        );
      }
      if (input.payout) {
        throw ApiError.badRequest(
          ApiErrorCode.ValidationFailed,
          'payout is for a sale: a purchase delivers to address',
        );
      }
      return {
        ...input,
        address: normalizeRampAddress(input.network, input.address),
      };
    }
    if (!input.payout) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'payout is required for a sale: the account the local money goes to',
      );
    }
    if (input.address) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'address is for a purchase: a sale is paid out to payout',
      );
    }
    const rail = payoutNetworkOf(input.currency, input.payout.network);
    if (!rail) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `payout.network must be one of ${RAMP_CURRENCIES[input.currency].payoutNetworks.join(', ')} for ${input.currency}`,
      );
    }
    const needsBank = RAMP_CURRENCIES[input.currency].bankDetails;
    if (needsBank && (!input.payout.bankCode || !input.payout.accountType)) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `payout.bankCode and payout.accountType are required for ${input.currency}`,
      );
    }
    return {
      ...input,
      address: null,
      payout: {
        address: input.payout.address,
        network: rail,
        ...(needsBank
          ? {
              bankCode: input.payout.bankCode,
              accountType: input.payout.accountType,
            }
          : {}),
      },
    };
  }

  private byKey(
    consumerId: string,
    network: StellarNetwork,
    idempotencyKey: string,
  ): Promise<RampRow | null> {
    return this.prisma.localPaymentsRamp.findUnique({
      where: {
        consumerId_network_idempotencyKey: {
          consumerId,
          network,
          idempotencyKey,
        },
      },
      select: RAMP_SELECT,
    });
  }

  /** The ramp an `Idempotency-Key` opened, when this request has its terms. */
  private async replay(
    network: StellarNetwork,
    row: RampRow,
    requestHash: string,
  ): Promise<RampView> {
    if (row.requestHash !== requestHash) {
      throw ApiError.conflict(
        ApiErrorCode.IdempotencyConflict,
        'This Idempotency-Key was already used for a different ramp. Use a new key for a new request.',
      );
    }
    return toRampView(await this.refreshed(network, row, false));
  }

  /** Drops a ramp whose creation the partner refused, so the caller can try again under the same key. */
  private async release(id: string): Promise<void> {
    await this.prisma.localPaymentsRamp.deleteMany({
      where: { id, syntheticId: null },
    });
  }

  /**
   * Writes what the partner said of the ramp's synthetic. A sale whose
   * synthetic names no deposit address is given the person's own deposit
   * address on its network, read from the partner (`userNumber` when known).
   */
  private async apply(
    network: StellarNetwork,
    row: RampRow,
    snapshot: SyntheticSnapshot,
    userNumber: string | null,
  ): Promise<RampRow> {
    let depositAddress = snapshot.depositAddress ?? row.depositAddress;
    if (row.side === 'sell' && !depositAddress && userNumber) {
      depositAddress = await this.userDepositAddress(
        network,
        userNumber,
        row.cryptoNetwork,
      );
    }
    const status = snapshot.status ? rampStatusOf(snapshot) : row.status;
    try {
      return await this.prisma.localPaymentsRamp.update({
        where: { id: row.id },
        data: {
          syntheticId: snapshot.id ?? row.syntheticId,
          ...(snapshot.numberId
            ? { syntheticNumberId: snapshot.numberId }
            : {}),
          status,
          depositAddress,
          ...(snapshot.depositAlias
            ? { depositAlias: snapshot.depositAlias }
            : {}),
          ...(snapshot.depositExpiresAt
            ? { depositExpiresAt: snapshot.depositExpiresAt }
            : {}),
          ...(snapshot.againstAmount
            ? { fiatAmount: snapshot.againstAmount }
            : {}),
          ...(snapshot.assetAmount
            ? { tokenAmount: snapshot.assetAmount }
            : {}),
          ...(snapshot.price ? { price: snapshot.price } : {}),
          ...(snapshot.errorCodes.length > 0
            ? { errorCodes: snapshot.errorCodes }
            : {}),
          providerUpdatedAt: snapshot.updatedAt ?? row.providerUpdatedAt,
          checkedAt: new Date(),
        },
        select: RAMP_SELECT,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        this.logger.error(
          `${MANTECA_PROVIDER} synthetic ${snapshot.id} (${network}) is already held by another ramp; ${row.id} left as it was`,
        );
        return row;
      }
      throw error;
    }
  }

  /** The person's deposit address for `cryptoNetwork` at the partner, or null. */
  private async userDepositAddress(
    network: StellarNetwork,
    userNumber: string,
    cryptoNetwork: string,
  ): Promise<string | null> {
    try {
      const user = await this.client.user(network, userNumber);
      const addresses =
        user && isObject(user.addresses) ? user.addresses : null;
      const deposit =
        addresses && isObject(addresses.depositAddresses)
          ? addresses.depositAddresses[cryptoNetwork]
          : null;
      return typeof deposit === 'string' && deposit.trim() !== ''
        ? deposit.trim()
        : null;
    } catch (error) {
      this.logger.warn(
        `${MANTECA_PROVIDER} (${network}) user ${userNumber}'s ${cryptoNetwork} deposit address could not be read: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /**
   * The row, refreshed from the partner while it is open and was last asked
   * more than {@link RAMP_REFRESH_MS} ago (`force` asks now). A read never
   * fails because the partner is down: the row as it stands is served.
   */
  private async refreshed(
    network: StellarNetwork,
    row: RampRow,
    force: boolean,
  ): Promise<RampRow> {
    if (RAMP_FINAL_STATUSES.includes(row.status as RampStatus)) return row;
    const last = (row.checkedAt ?? row.createdAt).getTime();
    if (!force && Date.now() - last < RAMP_REFRESH_MS) return row;
    if (!this.client.isConfigured(network)) return row;
    try {
      const record = await this.client.synthetic(
        network,
        row.syntheticId ?? row.id,
      );
      const snapshot = record ? readSynthetic(record) : null;
      if (!snapshot?.id) {
        return await this.prisma.localPaymentsRamp.update({
          where: { id: row.id },
          data: { checkedAt: new Date() },
          select: RAMP_SELECT,
        });
      }
      if (!row.syntheticId && snapshot.externalId !== row.id) return row;
      const userNumber =
        row.side === 'sell' && !row.depositAddress && !snapshot.depositAddress
          ? await this.userNumberOf(row)
          : null;
      return await this.apply(network, row, snapshot, userNumber);
    } catch (error) {
      this.logger.warn(
        `Ramp ${row.id} (${network}) could not be refreshed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return row;
    }
  }

  /** The partner's user number of a ramp's owner. */
  private userNumberOf(row: RampRow): Promise<string | null> {
    return this.verifications.userNumber(
      row.consumerId,
      row.network as StellarNetwork,
    );
  }

  private assertAmount(input: RampQuoteInput): void {
    const problem = amountProblem(input.amount, input.amountUnit);
    if (problem) {
      throw ApiError.badRequest(ApiErrorCode.ValidationFailed, problem);
    }
  }

  private pairUnavailable(input: RampQuoteInput): ApiError {
    return ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      `${input.asset} is not priced in ${input.currency} right now`,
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

/** The terms an `Idempotency-Key` is bound to, hashed in a fixed order. */
function hashTerms(terms: CheckedRampTerms): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        terms.side,
        terms.asset,
        terms.currency,
        terms.network,
        terms.amountUnit,
        terms.amount,
        terms.address,
        terms.payout?.address ?? null,
        terms.payout?.network ?? null,
        terms.payout?.bankCode ?? null,
        terms.payout?.accountType ?? null,
      ]),
    )
    .digest('hex');
}

/** The partner's request for a ramp: the amount on the side the caller named. */
function rampRequest(
  userAnyId: string,
  externalId: string,
  terms: CheckedRampTerms,
): RampRequest {
  const amount =
    terms.amountUnit === 'fiat'
      ? { againstAmount: terms.amount }
      : { assetAmount: terms.amount };
  const destination =
    terms.side === 'buy'
      ? { address: terms.address as string, network: terms.network }
      : {
          address: terms.payout!.address,
          network: terms.payout!.network as string,
          ...(terms.payout!.bankCode
            ? { bankCode: terms.payout!.bankCode }
            : {}),
          ...(terms.payout!.accountType
            ? { accountType: terms.payout!.accountType }
            : {}),
        };
  return {
    userAnyId,
    externalId,
    asset: terms.asset,
    against: terms.currency,
    ...amount,
    destination,
    ...(terms.side === 'buy' && terms.currency === 'ARS'
      ? { preferDepositAddress: true }
      : {}),
  };
}
