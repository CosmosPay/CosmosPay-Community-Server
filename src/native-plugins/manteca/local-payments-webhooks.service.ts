import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { isUniqueViolation } from '@/common/prisma-errors';
import type { AppConfig, StellarNetwork } from '@/config/configuration';
import { LocalAccountsService } from '@/native-plugins/manteca/local-accounts.service';
import { LocalQrPaymentsService } from '@/native-plugins/manteca/local-qr-payments.service';
import { readSynthetic } from '@/native-plugins/manteca/local-ramp';
import { LocalRampsService } from '@/native-plugins/manteca/local-ramps.service';
import { readUser } from '@/native-plugins/manteca/local-verification';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import {
  deliveryId,
  eventUser,
  keyNames,
  readEnvelope,
  verifyingNetwork,
  type MantecaEnvelope,
} from '@/native-plugins/manteca/manteca-webhook';
import {
  MANTECA_ACCOUNT_EVENT,
  MANTECA_ACCOUNT_REVERSAL_EVENT,
  MANTECA_ACCOUNT_TRANSFER_EVENT,
  MANTECA_PROVIDER,
  MANTECA_REFUND_EVENT,
  MANTECA_SYNTHETIC_EVENT,
  MANTECA_USER_EVENTS,
} from '@/native-plugins/manteca/manteca.constants';
import { PrismaService } from '@/prisma/prisma.service';

/** The signed parts of a delivery, as the controller read them. */
export interface MantecaWebhookDelivery {
  rawBody: Buffer | undefined;
  signature: string | undefined;
}

type Handler = (
  network: StellarNetwork,
  envelope: MantecaEnvelope,
) => Promise<boolean>;

/**
 * The regional payments partner's webhook (`POST /v1/local-payments/webhooks`),
 * one endpoint for both environments.
 *
 * A delivery is accepted only when `md-webhook-signature` verifies under one
 * network's webhook secret; that network is the only one whose records it may
 * change. A forgery is `401`, which the partner never retries. The delivery
 * is recorded by the SHA-256 of its body before anything is applied, so a
 * retry (the same body) is applied once. What it reports is applied inline:
 * a status write, well inside the partner's ten-second budget. Only a failure
 * to record or apply it answers 5xx, and the partner delivers it again.
 *
 * It acts on the user events (`USER_ONBOARDING_UPDATE`, `USER_STATUS_UPDATE`,
 * `USER_CRIPTO_STATUS_UPDATE`), on `SYNTHETIC_STATUS_UPDATE` for ramps and QR
 * payments, on `PAYMENT_REFUND`, and on the local accounts' events
 * (`VIRTUAL_ACCOUNT_STATUS_UPDATE`, `VIRTUAL_ACCOUNT_TRANSFER_STATUS`,
 * `VIRTUAL_ACCOUNT_TRANSFER_REVERTED`); every other event is recorded and
 * acknowledged, for the releases that act on it.
 */
@Injectable()
export class LocalPaymentsWebhooks {
  private readonly logger = new Logger(LocalPaymentsWebhooks.name);

  private readonly handlers: Record<string, Handler> = {
    ...Object.fromEntries(
      MANTECA_USER_EVENTS.map((event) => [
        event,
        (network: StellarNetwork, envelope: MantecaEnvelope) =>
          this.onUser(network, envelope),
      ]),
    ),
    [MANTECA_SYNTHETIC_EVENT]: (network, envelope) =>
      this.onSynthetic(network, envelope),
    [MANTECA_REFUND_EVENT]: (network, envelope) =>
      this.onRefund(network, envelope),
    [MANTECA_ACCOUNT_EVENT]: (network, envelope) =>
      this.onAccount(network, envelope, (data) =>
        this.accounts.applyReported(network, data),
      ),
    [MANTECA_ACCOUNT_TRANSFER_EVENT]: (network, envelope) =>
      this.onAccount(network, envelope, (data) =>
        this.accounts.applyTransfer(network, data),
      ),
    [MANTECA_ACCOUNT_REVERSAL_EVENT]: (network, envelope) =>
      this.onAccount(network, envelope, (data) =>
        this.accounts.applyReversal(network, data),
      ),
  };

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly verifications: LocalVerificationService,
    private readonly ramps: LocalRampsService,
    private readonly qrPayments: LocalQrPaymentsService,
    private readonly accounts: LocalAccountsService,
  ) {}

  async receive(delivery: MantecaWebhookDelivery): Promise<{ received: true }> {
    const raw = delivery.rawBody;
    if (!raw || raw.length === 0) throw this.refuse('the body is empty');
    const environments = this.config.get('manteca', {
      infer: true,
    }).environments;
    const network = verifyingNetwork(raw, delivery.signature, {
      public: environments.public.webhookSecret,
      testnet: environments.testnet.webhookSecret,
    });
    if (!network) {
      throw this.refuse(
        delivery.signature
          ? 'md-webhook-signature verifies against no configured secret'
          : 'md-webhook-signature is missing',
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      this.logger.warn(
        `A signed ${MANTECA_PROVIDER} webhook (${network}) is not JSON; ignored`,
      );
      return { received: true };
    }
    const envelope = readEnvelope(body);
    if (!envelope) {
      this.logger.warn(
        `A signed ${MANTECA_PROVIDER} webhook (${network}) has no event name; ignored`,
      );
      return { received: true };
    }

    const id = deliveryId(raw);
    try {
      await this.prisma.localPaymentsWebhookEvent.create({
        data: { id, network, event: envelope.event },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const seen = await this.prisma.localPaymentsWebhookEvent.findUnique({
          where: { id },
          select: { processedAt: true },
        });
        // Applied already: acknowledged. Recorded but never applied (the
        // last attempt died after recording it): applied now.
        if (seen?.processedAt || !this.handlers[envelope.event]) {
          return { received: true };
        }
      } else {
        throw error;
      }
    }

    const handler = this.handlers[envelope.event];
    if (!handler) return { received: true };
    const applied = await handler(network, envelope);
    if (applied) {
      await this.prisma.localPaymentsWebhookEvent.update({
        where: { id },
        data: { processedAt: new Date() },
      });
    }
    return { received: true };
  }

  /** A user changed: their status or their onboarding tasks. */
  private async onUser(
    network: StellarNetwork,
    envelope: MantecaEnvelope,
  ): Promise<boolean> {
    const snapshot = readUser(eventUser(envelope.data));
    if (!snapshot.numberId && !snapshot.externalId) {
      this.logger.warn(
        `${MANTECA_PROVIDER} ${envelope.event} (${network}) names no user (keys: ${keyNames(envelope.data)}); ignored`,
      );
      return true;
    }
    const changed = await this.verifications.applyReported(network, snapshot);
    if (!changed) {
      this.logger.log(
        `${MANTECA_PROVIDER} ${envelope.event} (${network}) for user ${snapshot.numberId ?? snapshot.externalId} changed nothing here`,
      );
    }
    return true;
  }

  /** A synthetic operation moved: a ramp's or a QR payment's. */
  private async onSynthetic(
    network: StellarNetwork,
    envelope: MantecaEnvelope,
  ): Promise<boolean> {
    const snapshot = readSynthetic(envelope.data);
    if (!snapshot.id && !snapshot.externalId) {
      this.logger.warn(
        `${MANTECA_PROVIDER} ${envelope.event} (${network}) names no synthetic (keys: ${keyNames(envelope.data)}); ignored`,
      );
      return true;
    }
    const applied =
      (await this.ramps.applyReported(network, snapshot)) ||
      (await this.qrPayments.applyReported(network, snapshot));
    if (!applied) {
      this.logger.log(
        `${MANTECA_PROVIDER} ${envelope.event} (${network}) for synthetic ${snapshot.id ?? snapshot.externalId} changed nothing here`,
      );
    }
    return true;
  }

  /** A QR payment was refunded, in part or in full. */
  private async onRefund(
    network: StellarNetwork,
    envelope: MantecaEnvelope,
  ): Promise<boolean> {
    if (!(await this.qrPayments.applyRefund(network, envelope.data))) {
      this.logger.warn(
        `${MANTECA_PROVIDER} ${envelope.event} (${network}) matched no QR payment here (keys: ${keyNames(envelope.data)})`,
      );
    }
    return true;
  }

  /** A local account, or money into or out of one, as `apply` records it. */
  private async onAccount(
    network: StellarNetwork,
    envelope: MantecaEnvelope,
    apply: (data: unknown) => Promise<boolean>,
  ): Promise<boolean> {
    if (!(await apply(envelope.data))) {
      this.logger.warn(
        `${MANTECA_PROVIDER} ${envelope.event} (${network}) matched no local account here (keys: ${keyNames(envelope.data)})`,
      );
    }
    return true;
  }

  private refuse(why: string): ApiError {
    this.logger.warn(`Refused a ${MANTECA_PROVIDER} webhook: ${why}`);
    return ApiError.unauthorized(
      ApiErrorCode.WebhookSignatureInvalid,
      'Invalid webhook signature',
    );
  }
}
