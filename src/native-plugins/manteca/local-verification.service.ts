import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { isUniqueViolation } from '@/common/prisma-errors';
import { PublicRecordTokens } from '@/common/public-record-token';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { resolveNetwork } from '@/common/stellar-network';
import { UpstreamStatusError } from '@/common/upstream-http';
import type { AppConfig, StellarNetwork } from '@/config/configuration';
import {
  isIdentityConflict,
  mantecaRefusal,
  readUser,
  taxIdHint,
  toVerificationView,
  type UserSnapshot,
  type VerificationView,
} from '@/native-plugins/manteca/local-verification';
import { mantecaPrefixOf } from '@/native-plugins/manteca/manteca-config';
import {
  MantecaClient,
  type MantecaPersonalData,
} from '@/native-plugins/manteca/manteca.client';
import {
  DOCUMENT_UPLOAD_TTL_S,
  MANTECA_EXCHANGES,
  MANTECA_PROVIDER,
  VERIFICATION_REFRESH_MS,
  type DocumentSide,
  type LocalPaymentsCountry,
} from '@/native-plugins/manteca/manteca.constants';
import { PrismaService } from '@/prisma/prisma.service';
import type { Prisma } from '@generated/prisma/client';

/** What starting a verification takes, once its fields passed the DTO. */
export interface StartVerificationInput {
  country: LocalPaymentsCountry;
  taxId: string;
  email: string;
  personalData?: MantecaPersonalData;
}

/** A link the identity document's side is uploaded to. */
export interface DocumentUploadView {
  side: DocumentSide;
  method: 'PUT';
  uploadUrl: string;
  expiresInSeconds: number;
}

/** The columns every use of a verification loads. */
const VERIFICATION_SELECT = {
  id: true,
  network: true,
  country: true,
  taxIdHint: true,
  providerUserId: true,
  status: true,
  tasks: true,
  providerUpdatedAt: true,
  checkedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** A verification as {@link VERIFICATION_SELECT} loads it. */
interface VerificationRow {
  id: string;
  network: string;
  country: string;
  taxIdHint: string;
  providerUserId: string | null;
  status: string;
  tasks: unknown;
  providerUpdatedAt: Date | null;
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const UNAVAILABLE = 'Local payments are not available on this deployment.';

/**
 * Identity verification for local payments: each account's person at the
 * regional payments partner (the end-user model: the partner runs the KYC,
 * hosts the document check and decides when the person may operate). One per
 * consumer and network: a production key verifies at the partner's
 * production, a sandbox key at its sandbox.
 *
 * The shared public key is every anonymous wallet at once, so it can hold no
 * person (`403 account_required`). The partner's answers are the truth; the
 * row mirrors them, refreshed by the partner's webhook and, at most every
 * {@link VERIFICATION_REFRESH_MS}, by a read.
 */
@Injectable()
export class LocalVerificationService {
  private readonly logger = new Logger(LocalVerificationService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly recordTokens: PublicRecordTokens,
    private readonly client: MantecaClient,
  ) {}

  /** The caller's verification on the key's network (`status: none` without one). */
  async view(consumer: GatewayConsumer): Promise<VerificationView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.find(consumerId, network);
    if (!row) return toVerificationView(null);
    return toVerificationView(await this.refreshed(network, row));
  }

  /**
   * Starts the caller's verification: creates the person at the partner with
   * the row's id as their `externalId`. A creation the partner answered with
   * "this person exists" is adopted when the person is this row's (a creation
   * that died half way); otherwise the person belongs to another account
   * (`409 identity_in_use`).
   */
  async start(
    consumer: GatewayConsumer,
    input: StartVerificationInput,
  ): Promise<VerificationView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.claim(consumerId, network, input);

    let snapshot: UserSnapshot;
    try {
      snapshot = readUser(
        await this.client.createUser(network, {
          email: input.email,
          legalId: input.taxId,
          exchange: MANTECA_EXCHANGES[input.country],
          externalId: row.id,
          type: 'INDIVIDUAL',
          ...(input.personalData ? { personalData: input.personalData } : {}),
        }),
      );
    } catch (error) {
      // No answer (a timeout, a dead socket) is not a refusal: the partner
      // may have created the person. The row is kept, so the next attempt
      // runs under the same `externalId` and adopts it.
      if (!(error instanceof UpstreamStatusError)) throw error;
      if (!isIdentityConflict(error)) {
        await this.release(row.id);
        throw mantecaRefusal(error);
      }
      let own: UserSnapshot | null;
      try {
        own = await this.ownUser(network, row.id);
      } catch (readError) {
        throw readError instanceof UpstreamStatusError
          ? mantecaRefusal(readError)
          : readError;
      }
      if (own) return toVerificationView(await this.apply(row, own));
      await this.release(row.id);
      throw ApiError.conflict(
        ApiErrorCode.IdentityInUse,
        'This tax id or email is already verified under another account. Sign in with that account.',
      );
    }
    if (!snapshot.numberId) {
      // A 2xx without the user's number: kept, and found again by its
      // externalId on the next read.
      this.logger.warn(
        `${MANTECA_PROVIDER} (${network}) created verification ${row.id} without a user number`,
      );
      return toVerificationView(row);
    }
    return toVerificationView(await this.apply(row, snapshot));
  }

  /** A one-time link to upload one side of the identity document to. */
  async documentUpload(
    consumer: GatewayConsumer,
    side: DocumentSide,
    fileName: string,
  ): Promise<DocumentUploadView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.find(consumerId, network);
    if (!row?.providerUserId) {
      throw ApiError.conflict(
        ApiErrorCode.VerificationRequired,
        'Start a verification first: POST /v1/local-payments/verification.',
      );
    }
    let answer: Record<string, unknown>;
    try {
      answer = await this.client.identityUploadUrl(network, {
        userAnyId: row.providerUserId,
        side,
        fileName,
      });
    } catch (error) {
      throw error instanceof UpstreamStatusError
        ? mantecaRefusal(
            error,
            'The regional payments partner refused this upload: check the file name and its extension.',
          )
        : error;
    }
    const url = typeof answer.url === 'string' ? answer.url : '';
    if (!isHttpsUrl(url)) {
      this.logger.warn(
        `${MANTECA_PROVIDER} (${network}) answered an upload link that is not an https URL`,
      );
      throw ApiError.unavailable(
        ApiErrorCode.LocalPaymentsUnavailable,
        'Local payments are not available right now: retry shortly.',
      );
    }
    return {
      side,
      method: 'PUT',
      uploadUrl: url,
      expiresInSeconds: DOCUMENT_UPLOAD_TTL_S,
    };
  }

  /**
   * The partner's user number of the person who may operate for this
   * consumer on this network: a verification that is `active`. Anything else
   * is `409 verification_required`, saying what is missing.
   */
  async operatingUser(
    consumerId: string,
    network: StellarNetwork,
  ): Promise<string> {
    const row = await this.find(consumerId, network);
    if (!row?.providerUserId) {
      throw ApiError.conflict(
        ApiErrorCode.VerificationRequired,
        'Start a verification first: POST /v1/local-payments/verification.',
      );
    }
    if (row.status !== 'active') {
      throw ApiError.conflict(
        ApiErrorCode.VerificationRequired,
        `Your verification is ${row.status === 'inactive' ? 'inactive' : 'not complete yet'}: local payments need it active (GET /v1/local-payments/verification).`,
      );
    }
    return row.providerUserId;
  }

  /** The partner's user number for this consumer on this network, active or not; null without one. */
  async userNumber(
    consumerId: string,
    network: StellarNetwork,
  ): Promise<string | null> {
    return (await this.find(consumerId, network))?.providerUserId ?? null;
  }

  /**
   * Applies a user the partner reported in a webhook, unless it is older than
   * what the row holds. The row is found by the partner's user number, or by
   * its own id (the `externalId`) when the creation's answer was lost.
   * Answers whether a row was changed.
   */
  async applyReported(
    network: StellarNetwork,
    snapshot: UserSnapshot,
  ): Promise<boolean> {
    const or = [
      ...(snapshot.numberId ? [{ providerUserId: snapshot.numberId }] : []),
      ...(snapshot.externalId ? [{ id: snapshot.externalId }] : []),
    ];
    if (or.length === 0) return false;
    const row = await this.prisma.localPaymentsVerification.findFirst({
      where: { network, OR: or },
      select: VERIFICATION_SELECT,
    });
    if (!row) return false;
    if (
      row.providerUserId &&
      snapshot.numberId &&
      row.providerUserId !== snapshot.numberId
    ) {
      this.logger.warn(
        `${MANTECA_PROVIDER} (${network}) reported user ${snapshot.numberId} for verification ${row.id}, which holds ${row.providerUserId}; ignored`,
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
    await this.apply(row, snapshot);
    return true;
  }

  private find(
    consumerId: string,
    network: StellarNetwork,
  ): Promise<VerificationRow | null> {
    return this.prisma.localPaymentsVerification.findUnique({
      where: { consumerId_network: { consumerId, network } },
      select: VERIFICATION_SELECT,
    });
  }

  /**
   * The row a creation runs under: a new one, or one whose earlier creation
   * never got the partner's user number (it died half way, or the partner
   * answered without it). A verification that has one is `409 verification_exists`.
   */
  private async claim(
    consumerId: string,
    network: StellarNetwork,
    input: StartVerificationInput,
  ): Promise<VerificationRow> {
    const existing = await this.find(consumerId, network);
    if (existing?.providerUserId) throw this.exists();
    if (existing) {
      return this.prisma.localPaymentsVerification.update({
        where: { id: existing.id },
        data: { country: input.country, taxIdHint: taxIdHint(input.taxId) },
        select: VERIFICATION_SELECT,
      });
    }
    try {
      return await this.prisma.localPaymentsVerification.create({
        data: {
          consumerId,
          network,
          country: input.country,
          taxIdHint: taxIdHint(input.taxId),
        },
        select: VERIFICATION_SELECT,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw this.exists();
      throw error;
    }
  }

  /** Drops a row whose creation the partner refused, so the caller can try again. */
  private async release(id: string): Promise<void> {
    await this.prisma.localPaymentsVerification.deleteMany({
      where: { id, providerUserId: null },
    });
  }

  /** The partner's user created under this row's id, or null. */
  private async ownUser(
    network: StellarNetwork,
    rowId: string,
  ): Promise<UserSnapshot | null> {
    const record = await this.client.user(network, rowId);
    if (!record) return null;
    const snapshot = readUser(record);
    return snapshot.externalId === rowId && snapshot.numberId ? snapshot : null;
  }

  /** Writes what the partner said of the row's person. */
  private async apply(
    row: VerificationRow,
    snapshot: UserSnapshot,
  ): Promise<VerificationRow> {
    try {
      return await this.prisma.localPaymentsVerification.update({
        where: { id: row.id },
        data: {
          providerUserId: snapshot.numberId ?? row.providerUserId,
          ...(snapshot.status ? { status: snapshot.status } : {}),
          ...(Object.keys(snapshot.tasks).length > 0
            ? { tasks: snapshot.tasks as unknown as Prisma.InputJsonObject }
            : {}),
          providerUpdatedAt: snapshot.updatedAt ?? row.providerUpdatedAt,
          checkedAt: new Date(),
        },
        select: VERIFICATION_SELECT,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        // The partner's user is already another row's on this network.
        this.logger.error(
          `${MANTECA_PROVIDER} user ${snapshot.numberId} (${row.network}) is already held by another verification; ${row.id} left as it was`,
        );
        return row;
      }
      throw error;
    }
  }

  /**
   * The row, refreshed from the partner when it was last asked more than
   * {@link VERIFICATION_REFRESH_MS} ago. A read never fails because the
   * partner is down: the row as it stands is served, and the failure logged.
   */
  private async refreshed(
    network: StellarNetwork,
    row: VerificationRow,
  ): Promise<VerificationRow> {
    const last = (row.checkedAt ?? row.createdAt).getTime();
    if (Date.now() - last < VERIFICATION_REFRESH_MS) return row;
    if (!this.client.isConfigured(network)) return row;
    try {
      const snapshot = row.providerUserId
        ? readUser(await this.client.user(network, row.providerUserId))
        : await this.ownUser(network, row.id);
      if (!snapshot?.numberId) {
        return await this.prisma.localPaymentsVerification.update({
          where: { id: row.id },
          data: { checkedAt: new Date() },
          select: VERIFICATION_SELECT,
        });
      }
      return await this.apply(row, snapshot);
    } catch (error) {
      this.logger.warn(
        `Verification ${row.id} (${network}) could not be refreshed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return row;
    }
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

  private exists(): ApiError {
    return ApiError.conflict(
      ApiErrorCode.VerificationExists,
      'This account already started a verification on this network: read it with GET /v1/local-payments/verification.',
    );
  }
}

/** Whether `value` is an absolute https URL. */
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}
