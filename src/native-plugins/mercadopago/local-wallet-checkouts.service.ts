import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CheckoutMethods,
  type CheckoutMethodOffer,
  type CheckoutMethodProvider,
  type CheckoutSessionOfferTerms,
} from '@/checkout-sessions/checkout-methods';
import type { CheckoutLocalCurrency } from '@/checkout-sessions/checkout-sessions.constants';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { resolvePlanCommissionBps } from '@/common/plan-commission';
import { isUniqueViolation } from '@/common/prisma-errors';
import type { AppConfig } from '@/config/configuration';
import {
  commissionOf,
  notificationSignature,
  notificationUrlOf,
  paymentProblem,
  preferenceBody,
  readPayment,
  withdrawalBody,
  type PartnerPayment,
} from '@/native-plugins/mercadopago/local-wallet';
import { LocalWalletTokens } from '@/native-plugins/mercadopago/local-wallet-tokens.service';
import { isMercadoPagoConfigured } from '@/native-plugins/mercadopago/mercadopago-config';
import { MercadoPagoClient } from '@/native-plugins/mercadopago/mercadopago.client';
import {
  LOCAL_WALLET_CHECK_MIN_INTERVAL_MS,
  LOCAL_WALLET_LATE_PAYMENT_WINDOW_MS,
  LOCAL_WALLET_POLL_BATCH,
  LOCAL_WALLET_WITHDRAWN_WATCH_MS,
} from '@/native-plugins/mercadopago/mercadopago.constants';
import { PrismaService } from '@/prisma/prisma.service';

const CHECKOUT_SELECT = {
  id: true,
  sessionId: true,
  connectionId: true,
  accountId: true,
  network: true,
  preferenceId: true,
  checkoutUrl: true,
  amount: true,
  currency: true,
  status: true,
  paymentId: true,
} as const;

type CheckoutRow = {
  id: string;
  sessionId: string;
  connectionId: string | null;
  accountId: string;
  network: string;
  preferenceId: string;
  checkoutUrl: string;
  amount: string;
  currency: string;
  status: string;
  paymentId: string | null;
};

/** What a notification carried, as the controller read it. */
export interface LocalWalletNotification {
  sessionId: string;
  signature: string | undefined;
  requestId: string | undefined;
  dataId: string | undefined;
}

/**
 * The `local_wallet` method of checkout sessions: a checkout at the local
 * wallet partner, created with the merchant's own token, that charges the
 * session's local price into the merchant's account there, the platform's
 * commission taken by the partner as its marketplace fee.
 *
 * A session completes on what the partner's own record says, read with the
 * merchant's token: an approved payment for this session (its
 * `external_reference`), into the merchant's account, in its currency, for
 * exactly its price, in the network's mode (`paymentProblem`). A notification
 * only says when to read (anyone could send one); so does the poller, for
 * the ones that never arrive. Reads of one checkout are spaced
 * (`LOCAL_WALLET_CHECK_MIN_INTERVAL_MS`), whoever asks.
 *
 * A payment after another method completed the session is kept as
 * `duplicate` and logged for the merchant to refund: the money is in their
 * account already. Owns `mercadopago_checkout`; the session is the core's,
 * reached through the ledger it registers in `CheckoutMethods`.
 */
@Injectable()
export class LocalWalletCheckoutsService
  implements CheckoutMethodProvider, OnModuleInit
{
  readonly method = 'local_wallet' as const;
  private readonly logger = new Logger(LocalWalletCheckoutsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly client: MercadoPagoClient,
    private readonly tokens: LocalWalletTokens,
    private readonly methods: CheckoutMethods,
  ) {}

  onModuleInit(): void {
    this.methods.register(this);
  }

  /**
   * The partner's checkout for a session priced in the currency of the
   * merchant's connected account on the session's network; null when there
   * is no such account, no local price or another currency.
   */
  async offer(
    session: CheckoutSessionOfferTerms,
    consumer: GatewayConsumer,
  ): Promise<CheckoutMethodOffer | null> {
    const app = this.config.get('mercadoPago', { infer: true });
    if (!isMercadoPagoConfigured(app)) return null;
    if (!session.localAmount || !session.localCurrency) return null;
    const existing = await this.prisma.mercadoPagoCheckout.findUnique({
      where: { sessionId: session.id },
      select: CHECKOUT_SELECT,
    });
    if (existing) return { url: existing.checkoutUrl };
    const connection = await this.prisma.mercadoPagoConnection.findUnique({
      where: {
        consumerId_network: {
          consumerId: session.consumerId,
          network: session.network,
        },
      },
    });
    if (!connection || connection.currency !== session.localCurrency) {
      return null;
    }
    const currency: CheckoutLocalCurrency = session.localCurrency;
    const fee = commissionOf(
      session.localAmount,
      currency,
      resolvePlanCommissionBps(this.config, consumer),
    );
    const token = await this.tokens.accessTokenOf(connection);
    const preference = await this.client.createPreference(
      token,
      preferenceBody({
        sessionId: session.id,
        title: session.description,
        amount: session.localAmount,
        currency,
        fee,
        notificationUrl: notificationUrlOf(app.publicBaseUrl, session.id),
        successUrl: session.successUrl,
        cancelUrl: session.cancelUrl,
        expiresAt: session.expiresAt,
      }),
      `checkout-session:${session.id}`,
    );
    const url =
      (session.network === 'testnet' && preference.sandbox_init_point) ||
      preference.init_point;
    if (!url || !preference.id) {
      throw new Error(
        `session ${session.id}: the partner's checkout came back without its id or page`,
      );
    }
    try {
      await this.prisma.mercadoPagoCheckout.create({
        data: {
          sessionId: session.id,
          connectionId: connection.id,
          accountId: connection.accountId,
          network: session.network,
          preferenceId: preference.id,
          checkoutUrl: url,
          amount: session.localAmount,
          currency,
          feeAmount: fee,
          expiresAt: session.expiresAt,
        },
      });
    } catch (error) {
      // Offered concurrently: the partner answered the same checkout (same idempotency key).
      if (!isUniqueViolation(error)) throw error;
    }
    this.logger.log(
      `Local wallet checkout for session ${session.id}: ${session.localAmount} ${currency} ` +
        `(fee ${fee}, account ${connection.accountId}, preference ${preference.id})`,
    );
    return { url };
  }

  /** Ends the partner's checkout of a session another method completed, or that expired. */
  async withdraw(sessionId: string): Promise<void> {
    const row = await this.prisma.mercadoPagoCheckout.findUnique({
      where: { sessionId },
      select: CHECKOUT_SELECT,
    });
    if (!row || row.status !== 'open') return;
    await this.endAtPartner(row);
    await this.prisma.mercadoPagoCheckout.updateMany({
      where: { id: row.id, status: 'open' },
      data: { status: 'withdrawn' },
    });
  }

  /** Withdraws every open checkout paid into one connection: it is about to be disconnected. */
  async withdrawConnection(connectionId: string): Promise<void> {
    const open = await this.prisma.mercadoPagoCheckout.findMany({
      where: { connectionId, status: 'open' },
      select: { sessionId: true },
    });
    for (const { sessionId } of open) {
      await this.withdraw(sessionId).catch((error: unknown) =>
        this.logger.warn(
          `Local wallet checkout of session ${sessionId} not withdrawn: ${String(error)}`,
        ),
      );
    }
  }

  /**
   * A notification from the partner: refused when it carries a signature
   * that does not verify, otherwise a reason to read the session's payments
   * now (spaced like any read). The same answer whether or not the session
   * has a checkout, so it tells nobody which ids exist.
   */
  async notify(
    notification: LocalWalletNotification,
  ): Promise<{ received: true }> {
    const secret = this.config.get('mercadoPago', {
      infer: true,
    }).webhookSecret;
    const signature = notificationSignature({
      header: notification.signature,
      requestId: notification.requestId,
      dataId: notification.dataId,
      secret,
      now: new Date(),
    });
    if (signature === 'invalid') {
      this.logger.warn(
        `Local wallet notification for session ${notification.sessionId} refused: bad signature`,
      );
      throw ApiError.unauthorized(
        ApiErrorCode.WebhookSignatureInvalid,
        'Invalid notification signature',
      );
    }
    await this.check(notification.sessionId).catch((error: unknown) =>
      this.logger.warn(
        `Local wallet checkout of session ${notification.sessionId} not read yet (polled later): ${String(error)}`,
      ),
    );
    return { received: true };
  }

  /**
   * One poll: the open checkouts (until an hour past their deadline) and the
   * ones withdrawn in the last minutes (a payment already under way when
   * another method won), each read at most once per interval.
   */
  async poll(now = new Date()): Promise<void> {
    const spaced = new Date(now.getTime() - LOCAL_WALLET_CHECK_MIN_INTERVAL_MS);
    const due = await this.prisma.mercadoPagoCheckout.findMany({
      where: {
        AND: [
          {
            OR: [
              {
                status: 'open',
                expiresAt: {
                  gt: new Date(
                    now.getTime() - LOCAL_WALLET_LATE_PAYMENT_WINDOW_MS,
                  ),
                },
              },
              {
                status: 'withdrawn',
                updatedAt: {
                  gt: new Date(now.getTime() - LOCAL_WALLET_WITHDRAWN_WATCH_MS),
                },
              },
            ],
          },
          { OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: spaced } }] },
        ],
      },
      select: { sessionId: true },
      orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: LOCAL_WALLET_POLL_BATCH,
    });
    for (const { sessionId } of due) {
      await this.check(sessionId, now).catch((error: unknown) =>
        this.logger.warn(
          `Local wallet checkout of session ${sessionId} not read: ${String(error)}`,
        ),
      );
    }
  }

  /**
   * Reads the partner's payments for a session and settles the first that
   * pays it. Spaced: a read within the interval of the last one does nothing.
   */
  async check(sessionId: string, now = new Date()): Promise<void> {
    const row = await this.prisma.mercadoPagoCheckout.findUnique({
      where: { sessionId },
      select: CHECKOUT_SELECT,
    });
    if (!row || row.status === 'paid' || row.status === 'duplicate') return;
    const claimed = await this.prisma.mercadoPagoCheckout.updateMany({
      where: {
        id: row.id,
        OR: [
          { lastCheckedAt: null },
          {
            lastCheckedAt: {
              lt: new Date(now.getTime() - LOCAL_WALLET_CHECK_MIN_INTERVAL_MS),
            },
          },
        ],
      },
      data: { lastCheckedAt: now },
    });
    if (claimed.count === 0) return;
    if (!row.connectionId) {
      this.logger.warn(
        `Local wallet checkout of session ${sessionId}: its account was disconnected, so its payments cannot be read`,
      );
      return;
    }
    const connection = await this.prisma.mercadoPagoConnection.findUnique({
      where: { id: row.connectionId },
    });
    if (!connection) return;
    const token = await this.tokens.accessTokenOf(connection);
    const payments = (await this.client.paymentsFor(token, sessionId))
      .map(readPayment)
      .filter((payment): payment is PartnerPayment => payment !== null);
    for (const payment of payments) {
      const problem = paymentProblem(payment, {
        sessionId,
        accountId: row.accountId,
        amount: row.amount,
        currency: row.currency as CheckoutLocalCurrency,
        live: row.network === 'public',
      });
      if (problem === null) {
        await this.settle(row, payment);
        return;
      }
      if (payment.status === 'approved') {
        this.logger.warn(
          `Local wallet payment ${payment.id} for session ${sessionId} does not pay it: ${problem}`,
        );
      }
    }
  }

  /** A payment that pays the checkout: completes the session, or is kept as a duplicate to refund. */
  private async settle(
    row: CheckoutRow,
    payment: PartnerPayment,
  ): Promise<void> {
    const sessions = this.methods.ledger();
    const completed = await sessions.completeByMethod(
      row.sessionId,
      'local_wallet',
      payment.id,
    );
    const session = completed
      ? null
      : await sessions.completionOf(row.sessionId);
    // Completed by this payment now, or before a crash kept this row from saying so.
    const ours =
      completed ||
      (session?.completedMethod === 'local_wallet' &&
        session.completedReference === payment.id);
    await this.prisma.mercadoPagoCheckout.updateMany({
      where: { id: row.id, status: { in: ['open', 'withdrawn'] } },
      data: {
        status: ours ? 'paid' : 'duplicate',
        paymentId: payment.id,
        paidAt: payment.approvedAt ?? new Date(),
      },
    });
    if (!ours) {
      this.logger.warn(
        `Local wallet payment ${payment.id} paid session ${row.sessionId}, which another method ` +
          `completed first (${session?.completedMethod ?? 'unknown'}): refund it from the merchant's account`,
      );
    }
  }

  /** Ends the partner's checkout now; a failure is logged, the row moves on regardless. */
  private async endAtPartner(row: CheckoutRow): Promise<void> {
    if (!row.connectionId) return;
    try {
      const connection = await this.prisma.mercadoPagoConnection.findUnique({
        where: { id: row.connectionId },
      });
      if (!connection) return;
      const token = await this.tokens.accessTokenOf(connection);
      await this.client.updatePreference(
        token,
        row.preferenceId,
        withdrawalBody(new Date()),
      );
    } catch (error) {
      this.logger.warn(
        `Local wallet checkout of session ${row.sessionId} not ended at the partner (it expires at its deadline): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
