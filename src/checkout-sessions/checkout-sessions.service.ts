import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import type { WebhookEventType } from '@generated/prisma/client';
import {
  CheckoutMethods,
  type CheckoutMethodProvider,
  type CheckoutSessionCompletion,
  type CheckoutSessionLedger,
} from '@/checkout-sessions/checkout-methods';
import {
  isSessionId,
  memoOf,
  statusOf,
  termsHash,
  toCheckoutSessionView,
  toPublicCheckoutSessionView,
  type CheckoutSessionRow,
  type CheckoutSessionTerms,
  type CheckoutSessionView,
  type PublicCheckoutSessionView,
} from '@/checkout-sessions/checkout-session';
import {
  CHECKOUT_IDEMPOTENCY_KEY_MAX,
  CHECKOUT_LATE_PAYMENT_WINDOW_MS,
  CHECKOUT_LOCAL_CURRENCY_DECIMALS,
  CHECKOUT_MSG_CHAINS,
  CHECKOUT_SESSION_MAX_MINUTES,
  CHECKOUT_SWEEP_BATCH_SIZE,
  CHECKOUT_SWEEP_MAX_PER_CYCLE,
  type CheckoutLocalCurrency,
  type PluginCheckoutMethod,
} from '@/checkout-sessions/checkout-sessions.constants';
import type { CreateCheckoutSessionDto } from '@/checkout-sessions/dto/create-checkout-session.dto';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { page, type Page } from '@/common/pagination';
import { isUniqueViolation } from '@/common/prisma-errors';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { resolveNetwork } from '@/common/stellar-network';
import type { AppConfig, StellarNetwork } from '@/config/configuration';
import { PaymentIntentsService } from '@/payment-intents/payment-intents.service';
import type { PaymentNetwork } from '@/payment-intents/payment-networks';
import { PrismaService } from '@/prisma/prisma.service';
import { resolveIdempotencyKey } from '@/stellar/stellar-operation-policy';
import {
  WEBHOOK_EVENT,
  type WebhookEventPayload,
} from '@/webhooks/webhook-events';
import { WebhookTerminalEmitter } from '@/webhooks/webhook-terminal-emitter.service';

/** The columns every use of a session loads. */
const SESSION_SELECT = {
  id: true,
  consumerId: true,
  network: true,
  status: true,
  amount: true,
  chain: true,
  destination: true,
  asset: true,
  assetIssuer: true,
  description: true,
  reference: true,
  successUrl: true,
  cancelUrl: true,
  localAmount: true,
  localCurrency: true,
  idempotencyKey: true,
  requestHash: true,
  paymentIntentId: true,
  completedMethod: true,
  completedReference: true,
  completedAt: true,
  notifiedAt: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
  methods: {
    select: { method: true, url: true },
    orderBy: { createdAt: 'asc' },
  },
} as const;

const NOT_FOUND = 'Checkout session not found';

/**
 * Checkout sessions: one purchase a merchant asks to be paid, offered to the
 * buyer in every way the merchant can be paid, and reported back with one
 * webhook, as a hosted checkout does.
 *
 * A session is paid to the merchant's own wallet. Its `crypto` method is a
 * payment intent this service creates with the merchant's key, under a memo
 * drawn from the session's id: the intent's idempotency key, so a retry, a
 * replay or two racing calls all land on the same intent. The session never
 * outlives that intent.
 *
 * Its other methods are served by native plugins ({@link CheckoutMethods}):
 * each is offered once the intent exists, and a plugin completes the session
 * through {@link completeByMethod}. Whichever method completes it, the
 * others are withdrawn (the intent cancelled, a plugin's checkout expired).
 *
 * It completes when its intent settles: on `PAYMENT_INTENT_SUCCEEDED` from the
 * internal bus, on any read, and on the sweep (`CheckoutSessionSweeperService`),
 * which also expires sessions past `expiresAt` and re-sends a terminal webhook
 * whose hand-off a crash interrupted. Completing is a compare-and-swap on the
 * status and the webhooks are durable, deduplicated by session and type, so
 * every path may try and the merchant hears once.
 *
 * One session belongs to one consumer and one network; another's is the 404
 * of a missing one. The shared public key holds none: the gateway refuses it.
 */
@Injectable()
export class CheckoutSessionsService
  implements CheckoutSessionLedger, OnModuleInit
{
  private readonly logger = new Logger(CheckoutSessionsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly paymentIntents: PaymentIntentsService,
    private readonly webhooks: WebhookTerminalEmitter,
    private readonly methods: CheckoutMethods,
  ) {}

  onModuleInit(): void {
    this.methods.registerLedger(this);
  }

  /**
   * Creates a session and its payment intent. The same `Idempotency-Key`
   * with the same terms answers the same session; with other terms, `409
   * idempotency_conflict`.
   */
  async create(
    consumer: GatewayConsumer,
    dto: CreateCheckoutSessionDto,
    idempotencyKeyHeader?: string,
  ): Promise<CheckoutSessionView> {
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const key = resolveIdempotencyKey(idempotencyKeyHeader);
    if (key && key.length > CHECKOUT_IDEMPOTENCY_KEY_MAX) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `Idempotency-Key must be at most ${CHECKOUT_IDEMPOTENCY_KEY_MAX} characters`,
      );
    }
    const terms = termsOf(dto);
    assertLocalPrice(terms);
    const hash = termsHash(terms);

    if (key) {
      const replay = await this.replay(
        consumer,
        consumerId,
        network,
        key,
        hash,
      );
      if (replay) return replay;
    }

    const minutes = terms.expiresInMinutes ?? CHECKOUT_SESSION_MAX_MINUTES;
    let row: CheckoutSessionRow;
    try {
      row = await this.prisma.checkoutSession.create({
        data: {
          consumerId,
          network,
          amount: terms.amount,
          chain: terms.chain,
          destination: terms.destination,
          asset: terms.assetCode,
          assetIssuer: terms.assetIssuer,
          description: terms.description,
          reference: terms.reference,
          successUrl: terms.successUrl,
          cancelUrl: terms.cancelUrl,
          localAmount: terms.localAmount,
          localCurrency: terms.localCurrency,
          idempotencyKey: key,
          requestHash: hash,
          expiresAt: new Date(Date.now() + minutes * 60 * 1000),
        },
        select: SESSION_SELECT,
      });
    } catch (error) {
      // The same key, created concurrently: answer what it created.
      if (!key || !isUniqueViolation(error)) throw error;
      const replay = await this.replay(
        consumer,
        consumerId,
        network,
        key,
        hash,
      );
      if (replay) return replay;
      throw error;
    }

    try {
      row = await this.withIntent(consumer, row);
    } catch (error) {
      // The intent refused the terms (an address, an asset): no session.
      await this.prisma.checkoutSession.deleteMany({
        where: { id: row.id, paymentIntentId: null },
      });
      throw error;
    }
    row = await this.withMethods(consumer, row);
    this.logger.log(
      `Created checkout session ${row.id}: ${row.amount} ${row.asset ?? ''} on ${row.chain} ` +
        `(consumer=${consumer.username}, network=${network}, intent=${row.paymentIntentId}, ` +
        `methods=${['crypto', ...row.methods.map((entry) => entry.method)].join(',')})`,
    );
    return this.view(row);
  }

  /** The consumer's sessions on the key's network, newest first. */
  async findAll(
    consumer: GatewayConsumer,
    bounds: { take: number; skip: number },
  ): Promise<Page<CheckoutSessionView>> {
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const where = { consumerId, network };
    const [rows, total] = await Promise.all([
      this.prisma.checkoutSession.findMany({
        where,
        select: SESSION_SELECT,
        orderBy: { createdAt: 'desc' },
        take: bounds.take,
        skip: bounds.skip,
      }),
      this.prisma.checkoutSession.count({ where }),
    ]);
    const now = new Date();
    return page(
      rows.map((row) => toCheckoutSessionView(row, this.checkoutUrl(), now)),
      total,
      bounds,
    );
  }

  /** One of the consumer's sessions, completed first if its intent settled. */
  async findOne(
    consumer: GatewayConsumer,
    id: string,
  ): Promise<CheckoutSessionView> {
    const row = await this.owned(consumer, id);
    return this.view(await this.reconciled(row));
  }

  /**
   * Ends a session before its time (the order was cancelled): its payment
   * intent is cancelled so nobody can pay it, then the session is `expired`
   * and `CHECKOUT_SESSION_EXPIRED` is sent. A session already paid answers
   * `completed`, as it stands; one already expired, as it stands.
   */
  async expire(
    consumer: GatewayConsumer,
    id: string,
  ): Promise<CheckoutSessionView> {
    let row = await this.reconciled(await this.owned(consumer, id));
    if (row.status === 'completed' || row.status === 'expired') {
      return this.view(row);
    }
    if (row.paymentIntentId) {
      try {
        await this.paymentIntents.transition(row.paymentIntentId, 'CANCELLED', {
          consumerUsername: consumer.username,
          actor: 'api',
          reason: `checkout session ${row.id} expired by the merchant`,
        });
      } catch (error) {
        // Already settled, expired or cancelled: whichever, read it below.
        this.logger.log(
          `Checkout session ${row.id}: intent ${row.paymentIntentId} not cancelled (${
            error instanceof Error ? error.message : String(error)
          })`,
        );
      }
      row = await this.reconciled(row);
      if (row.status === 'completed') return this.view(row);
    }
    const now = new Date();
    const moved = await this.prisma.checkoutSession.updateMany({
      where: { id: row.id, status: 'open' },
      data: {
        status: 'expired',
        expiresAt: row.expiresAt < now ? row.expiresAt : now,
        notifiedAt: null,
      },
    });
    if (moved.count === 1) {
      await this.methods.withdrawAll(row.id);
      await this.handOff(row.id);
    }
    return this.view(await this.load(row.id));
  }

  /**
   * A session as its buyer's page reads it, with no key: the id is the
   * capability. Completed first if its intent settled.
   */
  async findPublic(id: string): Promise<PublicCheckoutSessionView> {
    if (!isSessionId(id)) throw ApiError.notFound(NOT_FOUND);
    const row = await this.prisma.checkoutSession.findUnique({
      where: { id },
      select: SESSION_SELECT,
    });
    if (!row) throw ApiError.notFound(NOT_FOUND);
    return toPublicCheckoutSessionView(
      await this.reconciled(row),
      this.checkoutUrl(),
      new Date(),
    );
  }

  /**
   * How a session stands, for a plugin deciding what a payment it found
   * means: its status as read now, and the method and reference that
   * completed it. Null when no session has this id.
   */
  async completionOf(
    sessionId: string,
  ): Promise<CheckoutSessionCompletion | null> {
    if (!isSessionId(sessionId)) return null;
    const row = await this.prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      select: SESSION_SELECT,
    });
    if (!row) return null;
    return {
      status: statusOf(row, new Date()),
      completedMethod: row.completedMethod,
      completedReference: row.completedReference,
    };
  }

  /** A settled payment intent completes the session it belongs to, if any. */
  @OnEvent(WEBHOOK_EVENT, { async: true, promisify: true })
  async onEvent(payload: WebhookEventPayload): Promise<void> {
    if (payload.type !== 'PAYMENT_INTENT_SUCCEEDED') return;
    const id = (payload.data as { id?: unknown } | null)?.id;
    if (typeof id !== 'string') return;
    // Never in the way of the settlement or its webhooks: the sweep retries.
    await this.completeForIntent(id).catch((error: unknown) =>
      this.logger.warn(
        `Checkout session of intent ${id} not completed yet (swept later): ${String(error)}`,
      ),
    );
  }

  /** Completes the session of intent `intentId` when the intent settled. True when this call did. */
  async completeForIntent(intentId: string): Promise<boolean> {
    const row = await this.prisma.checkoutSession.findUnique({
      where: { paymentIntentId: intentId },
      select: SESSION_SELECT,
    });
    if (!row || row.status === 'completed') return false;
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { id: intentId },
      select: { status: true },
    });
    if (intent?.status !== 'SUCCEEDED') return false;
    return this.complete(row, 'crypto', null);
  }

  /**
   * A plugin's method was paid: completes the session with it, unless another
   * method completed it first (false then: the plugin keeps that payment as a
   * duplicate to refund). An `expired` session completes too: the money
   * reached the merchant, who has to know. `reference` is the method's own id
   * of the payment, published as `completedReference`.
   */
  async completeByMethod(
    sessionId: string,
    method: PluginCheckoutMethod,
    reference: string,
  ): Promise<boolean> {
    if (!isSessionId(sessionId)) return false;
    const row = await this.prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      select: SESSION_SELECT,
    });
    if (!row || row.status === 'completed') return false;
    return this.complete(row, method, reference);
  }

  /**
   * One sweep: completes sessions whose intent settled (a lost bus event),
   * expires open sessions past `expiresAt`, and hands every terminal webhook
   * not yet handed off to the emitter.
   */
  async sweep(now = new Date()): Promise<void> {
    await this.completeSettled(now);
    await this.expireDue(now);
    await this.notifyPending();
  }

  private async completeSettled(now: Date): Promise<void> {
    const since = new Date(now.getTime() - CHECKOUT_LATE_PAYMENT_WINDOW_MS);
    let cursor: string | undefined;
    for (
      let examined = 0;
      examined < CHECKOUT_SWEEP_MAX_PER_CYCLE;
      examined += CHECKOUT_SWEEP_BATCH_SIZE
    ) {
      const rows = await this.prisma.checkoutSession.findMany({
        where: {
          status: { in: ['open', 'expired'] },
          paymentIntentId: { not: null },
          expiresAt: { gt: since },
        },
        select: { id: true, paymentIntentId: true },
        orderBy: { id: 'asc' },
        take: CHECKOUT_SWEEP_BATCH_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (rows.length === 0) break;
      cursor = rows.at(-1)?.id;
      const settled = await this.prisma.paymentIntent.findMany({
        where: {
          id: { in: rows.map((row) => row.paymentIntentId!) },
          status: 'SUCCEEDED',
        },
        select: { id: true },
      });
      for (const intent of settled) await this.completeForIntent(intent.id);
      if (rows.length < CHECKOUT_SWEEP_BATCH_SIZE) break;
    }
  }

  private async expireDue(now: Date): Promise<void> {
    for (
      let examined = 0;
      examined < CHECKOUT_SWEEP_MAX_PER_CYCLE;
      examined += CHECKOUT_SWEEP_BATCH_SIZE
    ) {
      const due = await this.prisma.checkoutSession.findMany({
        where: { status: 'open', expiresAt: { lte: now } },
        select: { id: true },
        orderBy: { expiresAt: 'asc' },
        take: CHECKOUT_SWEEP_BATCH_SIZE,
      });
      if (due.length === 0) break;
      for (const { id } of due) {
        const moved = await this.prisma.checkoutSession.updateMany({
          where: { id, status: 'open', expiresAt: { lte: now } },
          data: { status: 'expired', notifiedAt: null },
        });
        if (moved.count === 1) {
          await this.methods.withdrawAll(id);
          await this.handOff(id);
        }
      }
      if (due.length < CHECKOUT_SWEEP_BATCH_SIZE) break;
    }
  }

  private async notifyPending(): Promise<void> {
    const pending = await this.prisma.checkoutSession.findMany({
      where: { status: { in: ['completed', 'expired'] }, notifiedAt: null },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: CHECKOUT_SWEEP_BATCH_SIZE,
    });
    for (const { id } of pending) await this.handOff(id);
  }

  /**
   * `open` or `expired` → `completed` by `method`, once; then the other
   * methods are withdrawn and the webhook handed off. Completed by a plugin's
   * method, the session's intent is cancelled so no wallet pays it too.
   */
  private async complete(
    row: CheckoutSessionRow,
    method: 'crypto' | PluginCheckoutMethod,
    reference: string | null,
  ): Promise<boolean> {
    const moved = await this.prisma.checkoutSession.updateMany({
      where: { id: row.id, status: { in: ['open', 'expired'] } },
      data: {
        status: 'completed',
        completedMethod: method,
        completedReference: reference,
        completedAt: new Date(),
        notifiedAt: null,
      },
    });
    if (moved.count !== 1) return false;
    this.logger.log(
      method === 'crypto'
        ? `Checkout session ${row.id} completed (crypto, intent ${row.paymentIntentId})`
        : `Checkout session ${row.id} completed (${method}, payment ${reference})`,
    );
    if (method !== 'crypto') await this.cancelIntent(row);
    await this.methods.withdrawAll(row.id, method);
    await this.handOff(row.id);
    return true;
  }

  /** The session's payment intent cancelled, so nobody pays it after another method did. Never throws. */
  private async cancelIntent(row: CheckoutSessionRow): Promise<void> {
    if (!row.paymentIntentId) return;
    try {
      const owner = await this.prisma.consumer.findUnique({
        where: { id: row.consumerId },
        select: { apisixUsername: true },
      });
      if (!owner) return;
      await this.paymentIntents.transition(row.paymentIntentId, 'CANCELLED', {
        consumerUsername: owner.apisixUsername,
        actor: 'system',
        reason: `checkout session ${row.id} paid by another method`,
      });
    } catch (error) {
      // Already settled or expired: a settled one is a duplicate the
      // merchant refunds; the log says which.
      this.logger.warn(
        `Checkout session ${row.id}: intent ${row.paymentIntentId} not cancelled (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  }

  /**
   * The session with every registered method offered on it, while it is
   * open: each provider asked once for the methods it has no row for. A
   * provider that refuses or fails leaves the session with the others.
   */
  private async withMethods(
    consumer: GatewayConsumer,
    row: CheckoutSessionRow,
  ): Promise<CheckoutSessionRow> {
    if (statusOf(row, new Date()) !== 'open') return row;
    const missing = this.methods
      .registered()
      .filter(
        (provider) =>
          !row.methods.some((entry) => entry.method === provider.method),
      );
    if (missing.length === 0) return row;
    let added = false;
    for (const provider of missing) {
      added = (await this.offer(provider, consumer, row)) || added;
    }
    return added ? this.load(row.id) : row;
  }

  /** One provider's offer recorded on the session; false when it made none. */
  private async offer(
    provider: CheckoutMethodProvider,
    consumer: GatewayConsumer,
    row: CheckoutSessionRow,
  ): Promise<boolean> {
    try {
      const offer = await provider.offer(
        {
          id: row.id,
          consumerId: row.consumerId,
          network: row.network as StellarNetwork,
          localAmount: row.localAmount,
          localCurrency: row.localCurrency as CheckoutLocalCurrency | null,
          description: row.description,
          successUrl: row.successUrl,
          cancelUrl: row.cancelUrl,
          expiresAt: row.expiresAt,
        },
        consumer,
      );
      if (!offer) return false;
      await this.prisma.checkoutSessionMethod.upsert({
        where: {
          sessionId_method: { sessionId: row.id, method: provider.method },
        },
        create: { sessionId: row.id, method: provider.method, url: offer.url },
        update: {},
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `Checkout session ${row.id}: ${provider.method} not offered: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  /** {@link notify}, never failing its caller: what it could not hand off, the sweep hands again. */
  private async handOff(id: string): Promise<void> {
    try {
      await this.notify(id);
    } catch (error) {
      this.logger.warn(
        `Checkout session ${id}: webhook not handed off yet (swept later): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Hands the webhook of the session's terminal status to the durable
   * emitter, then records the hand-off. A crash in between leaves
   * `notifiedAt` empty and the sweep hands it again; the emitter's claim
   * (session, type) makes that a no-op when it got through.
   */
  private async notify(id: string): Promise<void> {
    const row = await this.prisma.checkoutSession.findUnique({
      where: { id },
      select: {
        ...SESSION_SELECT,
        consumer: { select: { apisixUsername: true } },
      },
    });
    if (!row || row.notifiedAt) return;
    const type: WebhookEventType | null =
      row.status === 'completed'
        ? 'CHECKOUT_SESSION_COMPLETED'
        : row.status === 'expired'
          ? 'CHECKOUT_SESSION_EXPIRED'
          : null;
    if (!type) return;
    const { consumer, ...session } = row;
    await this.webhooks.emit(
      consumer.apisixUsername,
      type,
      toCheckoutSessionView(session, this.checkoutUrl(), new Date()),
    );
    await this.prisma.checkoutSession.updateMany({
      where: { id, status: row.status, notifiedAt: null },
      data: { notifiedAt: new Date() },
    });
  }

  /** The row, completed when its intent settled. Never fails a read on the intent. */
  private async reconciled(
    row: CheckoutSessionRow,
  ): Promise<CheckoutSessionRow> {
    if (row.status === 'completed' || !row.paymentIntentId) return row;
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { id: row.paymentIntentId },
      select: { status: true },
    });
    if (intent?.status !== 'SUCCEEDED') return row;
    await this.complete(row, 'crypto', null);
    return this.load(row.id);
  }

  /** The session answered for `key`, its intent made if it is missing; null when there is none. */
  private async replay(
    consumer: GatewayConsumer,
    consumerId: string,
    network: StellarNetwork,
    key: string,
    hash: string,
  ): Promise<CheckoutSessionView | null> {
    const existing = await this.prisma.checkoutSession.findFirst({
      where: { consumerId, network, idempotencyKey: key },
      select: SESSION_SELECT,
    });
    if (!existing) return null;
    if (existing.requestHash !== hash) {
      throw ApiError.conflict(
        ApiErrorCode.IdempotencyConflict,
        'This Idempotency-Key was already used for a checkout session with other terms.',
      );
    }
    const withIntent = await this.withIntent(consumer, existing);
    return this.view(
      await this.reconciled(await this.withMethods(consumer, withIntent)),
    );
  }

  /**
   * The session with its payment intent: created under the session's memo
   * (the same intent however often this runs), and the session's asset,
   * address and deadline taken from it.
   */
  private async withIntent(
    consumer: GatewayConsumer,
    row: CheckoutSessionRow,
  ): Promise<CheckoutSessionRow> {
    if (row.paymentIntentId) return row;
    const intent = await this.paymentIntents.createPay(consumer, {
      chain: row.chain as PaymentNetwork,
      destination: row.destination,
      amount: row.amount,
      ...(row.asset ? { assetCode: row.asset } : {}),
      ...(row.assetIssuer ? { assetIssuer: row.assetIssuer } : {}),
      memo: memoOf(row.id),
      ...(row.description && CHECKOUT_MSG_CHAINS.includes(row.chain)
        ? { msg: row.description }
        : {}),
    });
    // Never past the intent: an unset lifetime is the longest one, so this
    // makes the intent's deadline the default.
    const intentExpiry = intent.expiresAt ? new Date(intent.expiresAt) : null;
    const expiresAt =
      intentExpiry && intentExpiry < row.expiresAt
        ? intentExpiry
        : row.expiresAt;
    const linked = await this.prisma.checkoutSession.updateMany({
      where: { id: row.id, paymentIntentId: null },
      data: {
        paymentIntentId: intent.id,
        destination: intent.destination ?? row.destination,
        asset: intent.asset ?? row.asset,
        assetIssuer: intent.assetIssuer ?? row.assetIssuer,
        expiresAt,
      },
    });
    if (linked.count === 0) {
      this.logger.log(
        `Checkout session ${row.id}: intent linked concurrently; reading it back`,
      );
    }
    return this.load(row.id);
  }

  private async owned(
    consumer: GatewayConsumer,
    id: string,
  ): Promise<CheckoutSessionRow> {
    if (!isSessionId(id)) throw ApiError.notFound(NOT_FOUND);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.prisma.checkoutSession.findFirst({
      where: { id, consumerId, network },
      select: SESSION_SELECT,
    });
    if (!row) throw ApiError.notFound(NOT_FOUND);
    return row;
  }

  private async load(id: string): Promise<CheckoutSessionRow> {
    const row = await this.prisma.checkoutSession.findUnique({
      where: { id },
      select: SESSION_SELECT,
    });
    if (!row) throw ApiError.notFound(NOT_FOUND);
    return row;
  }

  private view(row: CheckoutSessionRow): CheckoutSessionView {
    return toCheckoutSessionView(row, this.checkoutUrl(), new Date());
  }

  private checkoutUrl(): string {
    return this.config.get('paymentIntents', { infer: true }).checkoutUrl;
  }
}

/** The DTO as the terms a session is made of and a replay is held to. */
function termsOf(dto: CreateCheckoutSessionDto): CheckoutSessionTerms {
  return {
    amount: dto.amount,
    chain: dto.chain ?? 'stellar',
    destination: dto.destination.trim(),
    assetCode: dto.assetCode ?? null,
    assetIssuer: dto.assetIssuer ?? null,
    description: dto.description || null,
    reference: dto.reference || null,
    successUrl: dto.successUrl ?? null,
    cancelUrl: dto.cancelUrl ?? null,
    expiresInMinutes: dto.expiresInMinutes ?? null,
    localAmount: dto.localAmount ?? null,
    localCurrency: dto.localCurrency ?? null,
  };
}

/**
 * A local price is both halves or neither, and carries no more decimals than
 * its currency is charged in.
 */
function assertLocalPrice(terms: CheckoutSessionTerms): void {
  if ((terms.localAmount === null) !== (terms.localCurrency === null)) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'localAmount and localCurrency go together: give both or neither',
    );
  }
  if (terms.localAmount === null || terms.localCurrency === null) return;
  const decimals =
    CHECKOUT_LOCAL_CURRENCY_DECIMALS[
      terms.localCurrency as CheckoutLocalCurrency
    ];
  const fraction = terms.localAmount.split('.')[1] ?? '';
  if (fraction.length > decimals) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      decimals === 0
        ? `localAmount in ${terms.localCurrency} takes no decimals`
        : `localAmount in ${terms.localCurrency} takes at most ${decimals} decimals`,
    );
  }
}
