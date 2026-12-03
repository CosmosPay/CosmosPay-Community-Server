import { createHash } from 'node:crypto';
import {
  CHECKOUT_METHODS,
  type CheckoutMethod,
  type CheckoutSessionStatus,
} from '@/checkout-sessions/checkout-sessions.constants';

/**
 * Checkout sessions, as pure rules: the payment intent's memo, the terms a
 * replay is held to, the status a row reads as, and the two views (the
 * merchant's, and the page's). No Nest, no database.
 */

/** A session's columns as every use of it loads them. */
export interface CheckoutSessionRow {
  id: string;
  consumerId: string;
  network: string;
  status: string;
  amount: string;
  chain: string;
  destination: string;
  asset: string | null;
  assetIssuer: string | null;
  description: string | null;
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  localAmount: string | null;
  localCurrency: string | null;
  idempotencyKey: string | null;
  requestHash: string;
  paymentIntentId: string | null;
  completedMethod: string | null;
  completedReference: string | null;
  completedAt: Date | null;
  notifiedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  /** The methods plugins serve on it, where each is paid. */
  methods: { method: string; url: string }[];
}

/** What a merchant asks for, once it passed the DTO. */
export interface CheckoutSessionTerms {
  amount: string;
  chain: string;
  destination: string;
  assetCode: string | null;
  assetIssuer: string | null;
  description: string | null;
  reference: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  expiresInMinutes: number | null;
  localAmount: string | null;
  localCurrency: string | null;
}

/**
 * The memo of a session's payment intent: a uint64 drawn from the session's
 * id. A payment intent's memo is its idempotency key, so every attempt to
 * create the session's intent (a retry, a replay, two racing calls) lands on
 * the same intent instead of a second one.
 */
export function memoOf(sessionId: string): string {
  const digest = createHash('sha256')
    .update(`checkout-session:${sessionId}`)
    .digest();
  return digest.readBigUInt64BE(0).toString();
}

/**
 * What a replay under the same `Idempotency-Key` is compared with: every
 * term, in a fixed order, hashed. A key sent again with other terms is
 * `409 idempotency_conflict`, never a second session. The local price was
 * added later and joins the list only when given, so a session created before
 * it hashes as it did.
 */
export function termsHash(terms: CheckoutSessionTerms): string {
  const ordered = [
    terms.amount,
    terms.chain,
    terms.destination,
    terms.assetCode,
    terms.assetIssuer,
    terms.description,
    terms.reference,
    terms.successUrl,
    terms.cancelUrl,
    terms.expiresInMinutes,
  ];
  if (terms.localAmount !== null || terms.localCurrency !== null) {
    ordered.push(terms.localAmount, terms.localCurrency);
  }
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

/** The status a row reads as: an `open` session past `expiresAt` is `expired`, stored or not. */
export function statusOf(
  row: Pick<CheckoutSessionRow, 'status' | 'expiresAt'>,
  now: Date,
): CheckoutSessionStatus {
  if (row.status === 'completed') return 'completed';
  if (row.status === 'expired' || row.expiresAt <= now) return 'expired';
  return 'open';
}

/** One way the session can be paid, and where the buyer does it. */
export interface CheckoutMethodView {
  method: CheckoutMethod;
  /** The page the buyer pays on for this method. */
  url: string;
  /** `crypto`: the session's payment intent. */
  paymentIntentId: string | null;
}

/**
 * The methods a session offers, as far as each is ready, in
 * {@link CHECKOUT_METHODS} order: its payment intent, then every method a
 * plugin recorded. A method no longer served (a value this release does not
 * know) is left out.
 */
export function methodsOf(
  row: Pick<CheckoutSessionRow, 'paymentIntentId' | 'methods'>,
  checkoutUrl: string,
): CheckoutMethodView[] {
  const views: CheckoutMethodView[] = [];
  for (const method of CHECKOUT_METHODS) {
    if (method === 'crypto') {
      if (row.paymentIntentId) {
        views.push({
          method,
          url: `${checkoutUrl}/${row.paymentIntentId}`,
          paymentIntentId: row.paymentIntentId,
        });
      }
      continue;
    }
    const offered = row.methods.find((entry) => entry.method === method);
    if (offered)
      views.push({ method, url: offered.url, paymentIntentId: null });
  }
  return views;
}

export interface CheckoutSessionView {
  id: string;
  status: CheckoutSessionStatus;
  amount: string;
  asset: string | null;
  assetIssuer: string | null;
  chain: string;
  destination: string;
  description: string | null;
  reference: string | null;
  /** Where to send the buyer: the page of the session's first method. */
  url: string | null;
  methods: CheckoutMethodView[];
  localAmount: string | null;
  localCurrency: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  completedMethod: string | null;
  completedReference: string | null;
  completedAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

/** The merchant's view: everything but the consumer, the key and its hash. */
export function toCheckoutSessionView(
  row: CheckoutSessionRow,
  checkoutUrl: string,
  now: Date,
): CheckoutSessionView {
  const methods = methodsOf(row, checkoutUrl);
  return {
    id: row.id,
    status: statusOf(row, now),
    amount: row.amount,
    asset: row.asset,
    assetIssuer: row.assetIssuer,
    chain: row.chain,
    destination: row.destination,
    description: row.description,
    reference: row.reference,
    url: methods.at(0)?.url ?? null,
    methods,
    localAmount: row.localAmount,
    localCurrency: row.localCurrency,
    successUrl: row.successUrl,
    cancelUrl: row.cancelUrl,
    completedMethod: row.completedMethod,
    completedReference: row.completedReference,
    completedAt: row.completedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface PublicCheckoutSessionView {
  id: string;
  status: CheckoutSessionStatus;
  amount: string;
  asset: string | null;
  assetIssuer: string | null;
  chain: string;
  description: string | null;
  methods: CheckoutMethodView[];
  localAmount: string | null;
  localCurrency: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  expiresAt: string;
}

/**
 * The page's view, read with no key: what the buyer pays, how, and where to
 * go after. Never the merchant's `reference`, account or wallet, which the
 * page has no use for.
 */
export function toPublicCheckoutSessionView(
  row: CheckoutSessionRow,
  checkoutUrl: string,
  now: Date,
): PublicCheckoutSessionView {
  return {
    id: row.id,
    status: statusOf(row, now),
    amount: row.amount,
    asset: row.asset,
    assetIssuer: row.assetIssuer,
    chain: row.chain,
    description: row.description,
    methods: methodsOf(row, checkoutUrl),
    localAmount: row.localAmount,
    localCurrency: row.localCurrency,
    successUrl: row.successUrl,
    cancelUrl: row.cancelUrl,
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** A uuid: anything else is the 404 of a missing session, before the table is read. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isSessionId(value: string): boolean {
  return UUID_RE.test(value);
}
