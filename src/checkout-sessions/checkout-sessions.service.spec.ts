import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  CheckoutMethods,
  type CheckoutMethodProvider,
} from '@/checkout-sessions/checkout-methods';
import { memoOf } from '@/checkout-sessions/checkout-session';
import { CheckoutSessionsService } from '@/checkout-sessions/checkout-sessions.service';
import type { CreateCheckoutSessionDto } from '@/checkout-sessions/dto/create-checkout-session.dto';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { WEBHOOK_EVENT, WebhookEventPayload } from '@/webhooks/webhook-events';

type Row = Record<string, unknown>;

class UniqueViolation extends Error {
  readonly code = 'P2002';
}

/** Equality, `in`, `not: null`, `gt`, `lte`: the filters this service writes. */
const matches = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([key, want]) => {
    if (want !== null && typeof want === 'object' && !(want instanceof Date)) {
      const filter = want as Record<string, unknown>;
      if ('in' in filter) return (filter.in as unknown[]).includes(row[key]);
      if ('not' in filter) return row[key] !== filter.not;
      if ('gt' in filter) return (row[key] as Date) > (filter.gt as Date);
      if ('lte' in filter) return (row[key] as Date) <= (filter.lte as Date);
    }
    return row[key] === want;
  });

function database() {
  const sessions: Row[] = [];
  const intents: Row[] = [];
  const offered: Row[] = [];
  /** A row as `SESSION_SELECT` reads it: with the methods plugins recorded on it. */
  const read = (row: Row): Row => ({
    ...row,
    methods: offered
      .filter((entry) => entry.sessionId === row.id)
      .map((entry) => ({ method: entry.method, url: entry.url })),
  });
  const taken = (candidate: Row, self: Row | null) =>
    sessions.some(
      (other) =>
        other !== self &&
        ((candidate.idempotencyKey != null &&
          other.consumerId === candidate.consumerId &&
          other.network === candidate.network &&
          other.idempotencyKey === candidate.idempotencyKey) ||
          (candidate.paymentIntentId != null &&
            other.paymentIntentId === candidate.paymentIntentId)),
    );
  const checkoutSession = {
    rows: sessions,
    create: jest.fn(({ data }: { data: Row }) => {
      const row: Row = {
        id: randomUUID(),
        status: 'open',
        asset: null,
        assetIssuer: null,
        paymentIntentId: null,
        localAmount: null,
        localCurrency: null,
        completedMethod: null,
        completedReference: null,
        completedAt: null,
        notifiedAt: null,
        createdAt: new Date(Date.now() + sessions.length),
        updatedAt: new Date(),
        ...data,
      };
      if (taken(row, null)) return Promise.reject(new UniqueViolation('P2002'));
      sessions.push(row);
      return Promise.resolve(read(row));
    }),
    findFirst: jest.fn(({ where }: { where: Row }) => {
      const row = sessions.find((candidate) => matches(candidate, where));
      return Promise.resolve(row ? read(row) : null);
    }),
    findUnique: jest.fn(({ where, select }: { where: Row; select?: Row }) => {
      const row = sessions.find((candidate) => matches(candidate, where));
      if (!row) return Promise.resolve(null);
      return Promise.resolve(
        select && 'consumer' in select
          ? {
              ...read(row),
              consumer: { apisixUsername: `user_${row.consumerId as string}` },
            }
          : read(row),
      );
    }),
    findMany: jest.fn(
      ({ where, take, skip }: { where: Row; take?: number; skip?: number }) =>
        Promise.resolve(
          sessions
            .filter((row) => matches(row, where))
            .slice(skip ?? 0, (skip ?? 0) + (take ?? 1000))
            .map(read),
        ),
    ),
    count: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(sessions.filter((row) => matches(row, where)).length),
    ),
    updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const hit = sessions.filter((row) => matches(row, where));
      for (const row of hit)
        Object.assign(row, data, { updatedAt: new Date() });
      return Promise.resolve({ count: hit.length });
    }),
    deleteMany: jest.fn(({ where }: { where: Row }) => {
      const before = sessions.length;
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (matches(sessions[i], where)) sessions.splice(i, 1);
      }
      return Promise.resolve({ count: before - sessions.length });
    }),
  };
  const paymentIntent = {
    rows: intents,
    findUnique: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(intents.find((row) => matches(row, where)) ?? null),
    ),
    findMany: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(intents.filter((row) => matches(row, where))),
    ),
  };
  const checkoutSessionMethod = {
    rows: offered,
    upsert: jest.fn(
      ({
        where,
        create,
      }: {
        where: { sessionId_method: { sessionId: string; method: string } };
        create: Row;
      }) => {
        const { sessionId, method } = where.sessionId_method;
        const existing = offered.find(
          (entry) => entry.sessionId === sessionId && entry.method === method,
        );
        if (existing) return Promise.resolve(existing);
        const row = { ...create, createdAt: new Date() };
        offered.push(row);
        return Promise.resolve(row);
      },
    ),
  };
  const consumer = {
    findUnique: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve({ apisixUsername: `user_${where.id}` }),
    ),
  };
  return { checkoutSession, paymentIntent, checkoutSessionMethod, consumer };
}

const key = (
  username: string,
  environment: 'prod' | 'dev' = 'dev',
): GatewayConsumer => ({
  username,
  credentialId: null,
  environment,
  role: 'user',
  permissions: ['payments:read', 'payments:write'],
  organizationId: null,
  plan: null,
  planSwapFeeBps: null,
});
const ana = key('cosmos_ana');
const bruno = key('cosmos_bruno');
const anaProduction = key('cosmos_ana', 'prod');

const DTO: CreateCheckoutSessionDto = {
  destination: 'GSELLERWALLET',
  amount: '25.50',
  assetCode: 'USDC',
  assetIssuer: 'GISSUER',
  description: 'Orden 1234',
  reference: 'order_1234',
  successUrl: 'https://shop.example.com/paid',
};

const INTENT_TTL_MS = 60 * 60 * 1000;

/** A plugin's method, as the local wallet plugin registers it. */
function walletProvider(
  offer: CheckoutMethodProvider['offer'] = (session) =>
    Promise.resolve(
      session.localAmount
        ? { url: `https://wallet.example/checkout/${session.id}` }
        : null,
    ),
) {
  return {
    method: 'local_wallet' as const,
    offer: jest.fn(offer),
    withdraw: jest.fn((_sessionId: string) => Promise.resolve()),
  };
}

function setup(providers: CheckoutMethodProvider[] = []) {
  const db = database();
  const methods = new CheckoutMethods();
  for (const provider of providers) methods.register(provider);
  const config = {
    get: jest.fn((path: string) => {
      if (path === 'apisix') return { publicConsumer: 'cosmos_public' };
      if (path === 'stellar') return { network: 'testnet' };
      if (path === 'paymentIntents')
        return { checkoutUrl: 'https://payments.cosmospay.lat' };
      throw new Error(`no config ${path}`);
    }),
  };
  const consumers = {
    resolveId: jest.fn((c: GatewayConsumer) =>
      Promise.resolve(`c_${c.username}`),
    ),
  };
  const paymentIntents = {
    createPay: jest.fn(
      (consumer: GatewayConsumer, dto: Record<string, string>) => {
        // Idempotent by memo, as the real service is.
        const existing = db.paymentIntent.rows.find(
          (intent) =>
            intent.memo === dto.memo && intent.owner === consumer.username,
        );
        if (existing) return Promise.resolve({ ...existing });
        const intent = {
          id: `pi_${db.paymentIntent.rows.length + 1}`,
          owner: consumer.username,
          memo: dto.memo,
          status: 'PENDING',
          destination: dto.destination,
          asset: dto.assetCode ?? 'XLM',
          assetIssuer: dto.assetIssuer ?? null,
          expiresAt: new Date(Date.now() + INTENT_TTL_MS),
        };
        db.paymentIntent.rows.push(intent);
        return Promise.resolve({ ...intent });
      },
    ),
    transition: jest.fn((id: string, to: string) => {
      const intent = db.paymentIntent.rows.find((row) => row.id === id)!;
      if (intent.status !== 'PENDING') {
        return Promise.reject(new Error(`${intent.status as string} -> ${to}`));
      }
      intent.status = to;
      return Promise.resolve(intent);
    }),
  };
  const webhooks = { emit: jest.fn(() => Promise.resolve(true)) };
  const service = new CheckoutSessionsService(
    config as never,
    db as never,
    consumers as never,
    paymentIntents as never,
    webhooks as never,
    methods,
  );
  const settle = (intentId: string) => {
    db.paymentIntent.rows.find((row) => row.id === intentId)!.status =
      'SUCCEEDED';
  };
  const emitted = () =>
    (
      webhooks.emit.mock.calls as unknown as [
        string,
        string,
        { id: string; status: string },
      ][]
    ).map(([user, type, data]) => `${user} ${type} ${data.status}`);
  return { db, paymentIntents, webhooks, service, settle, emitted };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the call to fail');
}

describe('CheckoutSessionsService', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('create', () => {
    it('creates the session and its payment intent under the session’s memo, sending the buyer to its page', async () => {
      const { paymentIntents, service } = setup();

      const session = await service.create(ana, DTO);

      expect(paymentIntents.createPay).toHaveBeenCalledWith(ana, {
        chain: 'stellar',
        destination: 'GSELLERWALLET',
        amount: '25.50',
        assetCode: 'USDC',
        assetIssuer: 'GISSUER',
        memo: memoOf(session.id),
        msg: 'Orden 1234',
      });
      expect(session).toMatchObject({
        status: 'open',
        amount: '25.50',
        asset: 'USDC',
        reference: 'order_1234',
        url: 'https://payments.cosmospay.lat/pi_1',
        methods: [{ method: 'crypto', paymentIntentId: 'pi_1' }],
      });
    });

    it('never outlives its payment intent, and keeps a shorter lifetime asked for', async () => {
      const { service } = setup();
      const byDefault = await service.create(ana, DTO);
      const short = await service.create(ana, { ...DTO, expiresInMinutes: 10 });
      const long = await service.create(ana, {
        ...DTO,
        expiresInMinutes: 24 * 60,
      });

      const ttl = (iso: string) => new Date(iso).getTime() - Date.now();
      expect(ttl(byDefault.expiresAt)).toBeGreaterThan(INTENT_TTL_MS - 5000);
      expect(ttl(byDefault.expiresAt)).toBeLessThanOrEqual(INTENT_TTL_MS);
      expect(ttl(short.expiresAt)).toBeLessThanOrEqual(10 * 60 * 1000);
      expect(ttl(long.expiresAt)).toBeLessThanOrEqual(INTENT_TTL_MS);
    });

    it('sends no message where the network carries none', async () => {
      const { paymentIntents, service } = setup();
      await service.create(ana, {
        ...DTO,
        chain: 'monad',
        destination: '0xabc',
      });
      expect(paymentIntents.createPay.mock.calls[0][1]).not.toHaveProperty(
        'msg',
      );
    });

    it('answers the same session for the same Idempotency-Key and terms, and refuses other terms', async () => {
      const { paymentIntents, service } = setup();
      const first = await service.create(ana, DTO, 'order_1234');
      const again = await service.create(ana, DTO, 'order_1234');

      expect(again.id).toBe(first.id);
      expect(paymentIntents.createPay).toHaveBeenCalledTimes(1);
      const conflict = await failure(
        service.create(ana, { ...DTO, amount: '30' }, 'order_1234'),
      );
      expect(conflict.code).toBe(ApiErrorCode.IdempotencyConflict);
      // Another network's key is another key space.
      expect(
        (await service.create(anaProduction, DTO, 'order_1234')).id,
      ).not.toBe(first.id);
    });

    it('keeps no session when the payment intent refuses the terms', async () => {
      const { db, paymentIntents, service } = setup();
      paymentIntents.createPay.mockRejectedValueOnce(
        ApiError.badRequest(ApiErrorCode.AssetUnsupported, 'no such asset'),
      );
      expect((await failure(service.create(ana, DTO))).code).toBe(
        ApiErrorCode.AssetUnsupported,
      );
      expect(db.checkoutSession.rows).toEqual([]);
    });

    it('makes the missing intent on a replay after a creation whose intent was never made', async () => {
      const { db, paymentIntents, service } = setup();
      const id = randomUUID();
      db.checkoutSession.rows.push({
        id,
        consumerId: 'c_cosmos_ana',
        network: 'testnet',
        status: 'open',
        amount: '25.50',
        chain: 'stellar',
        destination: 'GSELLERWALLET',
        asset: 'USDC',
        assetIssuer: 'GISSUER',
        description: 'Orden 1234',
        reference: 'order_1234',
        successUrl: 'https://shop.example.com/paid',
        cancelUrl: null,
        idempotencyKey: 'order_1234',
        requestHash: (
          await import('@/checkout-sessions/checkout-session')
        ).termsHash({
          amount: '25.50',
          chain: 'stellar',
          destination: 'GSELLERWALLET',
          assetCode: 'USDC',
          assetIssuer: 'GISSUER',
          description: 'Orden 1234',
          reference: 'order_1234',
          successUrl: 'https://shop.example.com/paid',
          cancelUrl: null,
          expiresInMinutes: null,
          localAmount: null,
          localCurrency: null,
        }),
        paymentIntentId: null,
        localAmount: null,
        localCurrency: null,
        completedMethod: null,
        completedReference: null,
        completedAt: null,
        notifiedAt: null,
        expiresAt: new Date(Date.now() + 24 * INTENT_TTL_MS),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const replay = await service.create(ana, DTO, 'order_1234');

      expect(replay).toMatchObject({
        id,
        methods: [{ paymentIntentId: 'pi_1' }],
      });
      expect(paymentIntents.createPay.mock.calls[0][1]).toMatchObject({
        memo: memoOf(id),
      });
    });
  });

  it('answers another account’s or network’s session, or an id that is no uuid, as missing', async () => {
    const { service } = setup();
    const session = await service.create(ana, DTO);
    for (const caller of [bruno, anaProduction]) {
      expect(
        (await failure(service.findOne(caller, session.id))).getStatus(),
      ).toBe(404);
      expect(
        (await failure(service.expire(caller, session.id))).getStatus(),
      ).toBe(404);
    }
    expect((await failure(service.findOne(ana, 'pi_1'))).getStatus()).toBe(404);
    expect((await service.findAll(bruno, { take: 20, skip: 0 })).total).toBe(0);
    expect((await service.findAll(ana, { take: 20, skip: 0 })).total).toBe(1);
  });

  describe('completion', () => {
    it('completes on the intent’s settlement event, once, with one webhook', async () => {
      const { service, settle, emitted } = setup();
      const session = await service.create(ana, DTO);
      settle('pi_1');
      const event = new WebhookEventPayload(
        'cosmos_ana',
        'PAYMENT_INTENT_SUCCEEDED',
        { id: 'pi_1' },
      );

      await service.onEvent(event);
      await service.onEvent(event);

      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_COMPLETED completed',
      ]);
      expect(await service.findOne(ana, session.id)).toMatchObject({
        status: 'completed',
        completedMethod: 'crypto',
      });
      expect(WEBHOOK_EVENT).toBe('webhook.event');
    });

    it('trusts no event whose intent did not settle, and ignores intents of no session', async () => {
      const { service, emitted } = setup();
      await service.create(ana, DTO);
      await service.onEvent(
        new WebhookEventPayload('cosmos_ana', 'PAYMENT_INTENT_SUCCEEDED', {
          id: 'pi_1',
        }),
      );
      await service.onEvent(
        new WebhookEventPayload('cosmos_ana', 'PAYMENT_INTENT_SUCCEEDED', {
          id: 'pi_404',
        }),
      );
      await service.onEvent(
        new WebhookEventPayload('cosmos_ana', 'PAYMENT_INTENT_CREATED', {
          id: 'pi_1',
        }),
      );
      expect(emitted()).toEqual([]);
    });

    it('completes on a read when the event was lost', async () => {
      const { service, settle, emitted } = setup();
      const session = await service.create(ana, DTO);
      settle('pi_1');
      expect((await service.findPublic(session.id)).status).toBe('completed');
      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_COMPLETED completed',
      ]);
    });
  });

  describe('expire', () => {
    it('cancels the intent so it cannot be paid, then expires the session with its webhook', async () => {
      const { db, paymentIntents, service, emitted } = setup();
      const session = await service.create(ana, DTO);

      const expired = await service.expire(ana, session.id);
      await service.expire(ana, session.id);

      expect(paymentIntents.transition).toHaveBeenCalledWith(
        'pi_1',
        'CANCELLED',
        expect.objectContaining({ actor: 'api' }),
      );
      expect(db.paymentIntent.rows[0].status).toBe('CANCELLED');
      expect(expired.status).toBe('expired');
      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_EXPIRED expired',
      ]);
    });

    it('answers a session already paid as completed', async () => {
      const { service, settle, emitted } = setup();
      const session = await service.create(ana, DTO);
      settle('pi_1');
      expect((await service.expire(ana, session.id)).status).toBe('completed');
      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_COMPLETED completed',
      ]);
    });
  });

  describe('sweep', () => {
    it('expires sessions past their deadline, and completes one whose payment landed after', async () => {
      const { db, service, settle, emitted } = setup();
      const session = await service.create(ana, DTO);
      db.checkoutSession.rows[0].expiresAt = new Date(Date.now() - 1000);

      await service.sweep();
      expect((await service.findOne(ana, session.id)).status).toBe('expired');

      settle('pi_1');
      await service.sweep();
      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_EXPIRED expired',
        'user_c_cosmos_ana CHECKOUT_SESSION_COMPLETED completed',
      ]);
      expect(db.checkoutSession.rows[0].status).toBe('completed');
    });

    it('hands again a webhook whose hand-off failed', async () => {
      const { db, webhooks, service, settle } = setup();
      await service.create(ana, DTO);
      settle('pi_1');
      // Both tries of the first sweep fail: completing, then its own retry.
      webhooks.emit
        .mockRejectedValueOnce(new Error('database blip'))
        .mockRejectedValueOnce(new Error('database blip'));

      await service.sweep();
      expect(db.checkoutSession.rows[0]).toMatchObject({
        status: 'completed',
        notifiedAt: null,
      });

      await service.sweep();
      expect(webhooks.emit).toHaveBeenCalledTimes(3);
      expect(db.checkoutSession.rows[0].notifiedAt).toBeInstanceOf(Date);
    });
  });
  describe('methods served by plugins', () => {
    const LOCAL = { localAmount: '25500.00', localCurrency: 'ARS' as const };

    it('offers a plugin method on a session priced in local money, and records where it is paid', async () => {
      const wallet = walletProvider();
      const { service } = setup([wallet]);
      const priced = await service.create(ana, { ...DTO, ...LOCAL });
      const unpriced = await service.create(ana, DTO);

      expect(priced.methods.map((m) => m.method)).toEqual([
        'crypto',
        'local_wallet',
      ]);
      expect(priced.methods[1]).toEqual({
        method: 'local_wallet',
        url: `https://wallet.example/checkout/${priced.id}`,
        paymentIntentId: null,
      });
      expect(priced).toMatchObject({
        localAmount: '25500.00',
        localCurrency: 'ARS',
      });
      expect(wallet.offer.mock.calls[0][0]).toMatchObject({
        id: priced.id,
        consumerId: 'c_cosmos_ana',
        network: 'testnet',
        localAmount: '25500.00',
        localCurrency: 'ARS',
      });
      expect(unpriced.methods.map((m) => m.method)).toEqual(['crypto']);
    });

    it('creates the session without the method when its plugin fails, and offers it again on a replay', async () => {
      const wallet = walletProvider();
      wallet.offer.mockRejectedValueOnce(new Error('partner down'));
      const { service } = setup([wallet]);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      const first = await service.create(ana, { ...DTO, ...LOCAL }, 'order_9');
      expect(first.methods.map((m) => m.method)).toEqual(['crypto']);
      const again = await service.create(ana, { ...DTO, ...LOCAL }, 'order_9');
      expect(again.id).toBe(first.id);
      expect(again.methods.map((m) => m.method)).toEqual([
        'crypto',
        'local_wallet',
      ]);
    });

    it('refuses half a local price, and decimals its currency is not charged in', async () => {
      const { service } = setup();
      expect(
        (await failure(service.create(ana, { ...DTO, localAmount: '100' })))
          .code,
      ).toBe(ApiErrorCode.ValidationFailed);
      expect(
        (await failure(service.create(ana, { ...DTO, localCurrency: 'ARS' })))
          .code,
      ).toBe(ApiErrorCode.ValidationFailed);
      expect(
        (
          await failure(
            service.create(ana, {
              ...DTO,
              localAmount: '1000.50',
              localCurrency: 'CLP',
            }),
          )
        ).message,
      ).toContain('no decimals');
    });

    it('holds a replay to the local price too', async () => {
      const { service } = setup([walletProvider()]);
      await service.create(ana, { ...DTO, ...LOCAL }, 'order_7');
      expect(
        (
          await failure(
            service.create(
              ana,
              { ...DTO, localAmount: '1.00', localCurrency: 'ARS' },
              'order_7',
            ),
          )
        ).code,
      ).toBe(ApiErrorCode.IdempotencyConflict);
    });

    it('completes once by the plugin’s method: the intent is cancelled, the reference published, the webhook sent', async () => {
      const wallet = walletProvider();
      const { db, paymentIntents, service, emitted, webhooks } = setup([
        wallet,
      ]);
      const session = await service.create(ana, { ...DTO, ...LOCAL });

      expect(
        await service.completeByMethod(session.id, 'local_wallet', '987654'),
      ).toBe(true);
      expect(
        await service.completeByMethod(session.id, 'local_wallet', '987654'),
      ).toBe(false);

      expect(paymentIntents.transition).toHaveBeenCalledWith(
        'pi_1',
        'CANCELLED',
        expect.objectContaining({
          actor: 'system',
          consumerUsername: 'user_c_cosmos_ana',
        }),
      );
      expect(db.paymentIntent.rows[0].status).toBe('CANCELLED');
      // The completing method is not told to withdraw.
      expect(wallet.withdraw).not.toHaveBeenCalled();
      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_COMPLETED completed',
      ]);
      const payload = (webhooks.emit.mock.calls[0] as unknown[])[2];
      expect(payload).toMatchObject({
        completedMethod: 'local_wallet',
        completedReference: '987654',
      });
    });

    it('does not let a plugin complete a session the crypto payment completed first, and withdraws it then', async () => {
      const wallet = walletProvider();
      const { service, settle } = setup([wallet]);
      const session = await service.create(ana, { ...DTO, ...LOCAL });
      settle('pi_1');
      expect((await service.findOne(ana, session.id)).completedMethod).toBe(
        'crypto',
      );
      expect(wallet.withdraw).toHaveBeenCalledWith(session.id);
      expect(
        await service.completeByMethod(session.id, 'local_wallet', '1'),
      ).toBe(false);
    });

    it('completes an expired session paid late by the plugin’s method', async () => {
      const { db, service, emitted } = setup([walletProvider()]);
      const session = await service.create(ana, { ...DTO, ...LOCAL });
      db.checkoutSession.rows[0].expiresAt = new Date(Date.now() - 1000);
      await service.sweep();
      expect(
        await service.completeByMethod(session.id, 'local_wallet', '55'),
      ).toBe(true);
      expect(emitted()).toEqual([
        'user_c_cosmos_ana CHECKOUT_SESSION_EXPIRED expired',
        'user_c_cosmos_ana CHECKOUT_SESSION_COMPLETED completed',
      ]);
    });

    it('withdraws the plugin’s method when the merchant or the sweep expires the session', async () => {
      const wallet = walletProvider();
      const { db, service } = setup([wallet]);
      const first = await service.create(ana, { ...DTO, ...LOCAL });
      await service.expire(ana, first.id);
      expect(wallet.withdraw).toHaveBeenCalledWith(first.id);

      const second = await service.create(ana, {
        ...DTO,
        ...LOCAL,
        reference: 'x',
      });
      db.checkoutSession.rows.find((row) => row.id === second.id)!.expiresAt =
        new Date(Date.now() - 1000);
      await service.sweep();
      expect(wallet.withdraw).toHaveBeenCalledWith(second.id);
    });

    it('refuses an id that is not a session', async () => {
      const { service } = setup([walletProvider()]);
      expect(await service.completeByMethod('nope', 'local_wallet', '1')).toBe(
        false,
      );
    });
  });
});
