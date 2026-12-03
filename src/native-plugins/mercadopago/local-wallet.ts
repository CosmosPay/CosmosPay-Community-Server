import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  CHECKOUT_LOCAL_CURRENCY_DECIMALS,
  type CheckoutLocalCurrency,
} from '@/checkout-sessions/checkout-sessions.constants';
import {
  LOCAL_WALLET_DEFAULT_ITEM_TITLE,
  LOCAL_WALLET_ITEM_TITLE_MAX,
  LOCAL_WALLET_SIGNATURE_TOLERANCE_MS,
  LOCAL_WALLET_SITE_CURRENCIES,
} from '@/native-plugins/mercadopago/mercadopago.constants';

/**
 * The local wallet method as pure rules: the OAuth URLs and PKCE, the
 * commission, what a checkout at the partner is made of, how a payment the
 * partner reports is read and judged, and a notification's signature. No
 * Nest, no database, no network.
 */

/** Where the partner sends a merchant back after authorizing: keyless, under `/v1/payment-links/`. */
export function redirectUriOf(publicBaseUrl: string): string {
  return `${publicBaseUrl}/v1/payment-links/local-wallet/callback`;
}

/** Where the partner notifies about one session's payments. */
export function notificationUrlOf(
  publicBaseUrl: string,
  sessionId: string,
): string {
  return `${publicBaseUrl}/v1/payment-links/checkout-sessions/${sessionId}/local-wallet/notifications`;
}

/** The PKCE challenge of a verifier (S256). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** The partner's authorization page for one connection attempt. */
export function authorizationUrl(input: {
  authUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(input.authUrl);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('platform_id', 'mp');
  url.searchParams.set('state', input.state);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/** The merchant's return page, told how the connection went. */
export function returnUrlWith(
  returnUrl: string,
  outcome: 'connected' | 'error',
  reason?: string,
): string {
  const url = new URL(returnUrl);
  url.searchParams.set('local_wallet', outcome);
  if (reason) url.searchParams.set('reason', reason);
  return url.toString();
}

/** The currency an account of the partner's `siteId` is charged in; null for a site this release does not serve. */
export function currencyOfSite(siteId: string): CheckoutLocalCurrency | null {
  return LOCAL_WALLET_SITE_CURRENCIES[siteId] ?? null;
}

/** A decimal string in `currency`'s minor units, or null when it is not one. */
export function toMinorUnits(
  amount: string,
  currency: CheckoutLocalCurrency,
): bigint | null {
  const decimals = CHECKOUT_LOCAL_CURRENCY_DECIMALS[currency];
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return null;
  return BigInt(match[1] + fraction.padEnd(decimals, '0'));
}

/** Minor units back to a decimal string with the currency's decimals. */
export function fromMinorUnits(
  units: bigint,
  currency: CheckoutLocalCurrency,
): string {
  const decimals = CHECKOUT_LOCAL_CURRENCY_DECIMALS[currency];
  if (decimals === 0) return units.toString();
  const text = units.toString().padStart(decimals + 1, '0');
  return `${text.slice(0, -decimals)}.${text.slice(-decimals)}`;
}

/**
 * The platform's commission on a local price, rounded down to the currency's
 * minor unit: `bps` of it, never all of it.
 */
export function commissionOf(
  amount: string,
  currency: CheckoutLocalCurrency,
  bps: number,
): string {
  const units = toMinorUnits(amount, currency) ?? 0n;
  const fee = (units * BigInt(Math.max(0, Math.trunc(bps)))) / 10_000n;
  return fromMinorUnits(fee < units ? fee : 0n, currency);
}

/** What a checkout at the partner is made of, for one session. */
export interface PreferenceTerms {
  sessionId: string;
  title: string | null;
  amount: string;
  currency: CheckoutLocalCurrency;
  fee: string;
  notificationUrl: string;
  successUrl: string | null;
  cancelUrl: string | null;
  expiresAt: Date;
}

/** The partner's date format: an offset, never a bare `Z`. */
function partnerDate(date: Date): string {
  return date.toISOString().replace('Z', '+00:00');
}

/**
 * The body of the partner's checkout (a preference) for one session: one
 * item at the local price, the commission as the marketplace fee, the
 * session's id as `external_reference`, approved or rejected only
 * (`binary_mode`: no pending cash voucher outliving the session), payable
 * until the session's deadline.
 */
export function preferenceBody(
  terms: PreferenceTerms,
): Record<string, unknown> {
  const title = (terms.title || LOCAL_WALLET_DEFAULT_ITEM_TITLE).slice(
    0,
    LOCAL_WALLET_ITEM_TITLE_MAX,
  );
  const fee = Number(terms.fee);
  return {
    items: [
      {
        id: terms.sessionId,
        title,
        quantity: 1,
        unit_price: Number(terms.amount),
        currency_id: terms.currency,
      },
    ],
    ...(fee > 0 ? { marketplace_fee: fee } : {}),
    external_reference: terms.sessionId,
    notification_url: terms.notificationUrl,
    ...(terms.successUrl
      ? {
          back_urls: {
            success: terms.successUrl,
            pending: terms.successUrl,
            failure: terms.cancelUrl ?? terms.successUrl,
          },
          auto_return: 'approved',
        }
      : {}),
    binary_mode: true,
    expires: true,
    expiration_date_to: partnerDate(terms.expiresAt),
    metadata: { checkout_session_id: terms.sessionId },
  };
}

/** The body that ends a checkout at the partner now. */
export function withdrawalBody(now: Date): Record<string, unknown> {
  return { expires: true, expiration_date_to: partnerDate(now) };
}

/** A payment as this plugin reads the partner's record of it. */
export interface PartnerPayment {
  id: string;
  status: string;
  externalReference: string | null;
  amount: number | null;
  currency: string | null;
  collectorId: string | null;
  liveMode: boolean | null;
  approvedAt: Date | null;
}

/** The partner's payment JSON, as {@link PartnerPayment}; null when it is not one. */
export function readPayment(raw: unknown): PartnerPayment | null {
  if (!raw || typeof raw !== 'object') return null;
  const payment = raw as Record<string, unknown>;
  const id = payment.id;
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const collector =
    payment.collector_id ??
    (payment.collector as Record<string, unknown> | undefined)?.id;
  const approved = payment.date_approved;
  return {
    id: String(id),
    status: typeof payment.status === 'string' ? payment.status : '',
    externalReference:
      typeof payment.external_reference === 'string'
        ? payment.external_reference
        : null,
    amount:
      typeof payment.transaction_amount === 'number'
        ? payment.transaction_amount
        : null,
    currency:
      typeof payment.currency_id === 'string' ? payment.currency_id : null,
    collectorId:
      typeof collector === 'number' || typeof collector === 'string'
        ? String(collector)
        : null,
    liveMode: typeof payment.live_mode === 'boolean' ? payment.live_mode : null,
    approvedAt:
      typeof approved === 'string' && !Number.isNaN(Date.parse(approved))
        ? new Date(approved)
        : null,
  };
}

/** What a payment must match to pay a checkout. */
export interface CheckoutToPay {
  sessionId: string;
  accountId: string;
  amount: string;
  currency: CheckoutLocalCurrency;
  /** The test network takes test payments only, and mainnet live ones only. */
  live: boolean;
}

/**
 * Why `payment` does not pay `checkout`, or null when it does: approved, for
 * this session, into the merchant's own account, in its currency, for exactly
 * its local price, in the network's mode. Read from the partner's record with
 * the merchant's token, never from a notification.
 */
export function paymentProblem(
  payment: PartnerPayment,
  checkout: CheckoutToPay,
): string | null {
  if (payment.status !== 'approved')
    return `status ${payment.status || 'none'}`;
  if (payment.externalReference !== checkout.sessionId) {
    return 'another external reference';
  }
  if (payment.collectorId !== checkout.accountId) return 'another collector';
  if (payment.currency !== checkout.currency) {
    return `currency ${payment.currency ?? 'none'}`;
  }
  const want = toMinorUnits(checkout.amount, checkout.currency);
  const paid =
    payment.amount === null
      ? null
      : toMinorUnits(
          payment.amount.toFixed(
            CHECKOUT_LOCAL_CURRENCY_DECIMALS[checkout.currency],
          ),
          checkout.currency,
        );
  if (want === null || paid === null || paid !== want) {
    return `amount ${payment.amount ?? 'none'}`;
  }
  if (payment.liveMode !== null && payment.liveMode !== checkout.live) {
    return payment.liveMode
      ? 'a live payment on the test network'
      : 'a test payment on mainnet';
  }
  return null;
}

/**
 * A notification's signature: `absent` when it carries none (a hint, read
 * against the partner's record like any other), `valid` when it is the
 * application secret's HMAC-SHA256 over the partner's manifest within the
 * time tolerance, `invalid` otherwise.
 */
export function notificationSignature(input: {
  header: string | undefined;
  requestId: string | undefined;
  dataId: string | undefined;
  secret: string;
  now: Date;
}): 'absent' | 'valid' | 'invalid' {
  if (!input.header) return 'absent';
  if (!input.secret) return 'absent';
  const parts = new Map(
    input.header.split(',').map((part) => {
      const [name, ...rest] = part.trim().split('=');
      return [name, rest.join('=')] as const;
    }),
  );
  const ts = parts.get('ts');
  const v1 = parts.get('v1');
  if (!ts || !v1 || !/^\d+$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1)) {
    return 'invalid';
  }
  // The partner sends seconds; tolerate milliseconds too.
  const at = ts.length > 11 ? Number(ts) : Number(ts) * 1000;
  if (
    Math.abs(input.now.getTime() - at) > LOCAL_WALLET_SIGNATURE_TOLERANCE_MS
  ) {
    return 'invalid';
  }
  const dataId =
    input.dataId && /^[a-z0-9]+$/i.test(input.dataId)
      ? input.dataId.toLowerCase()
      : input.dataId;
  let manifest = '';
  if (dataId) manifest += `id:${dataId};`;
  if (input.requestId) manifest += `request-id:${input.requestId};`;
  manifest += `ts:${ts};`;
  const expected = createHmac('sha256', input.secret).update(manifest).digest();
  const given = Buffer.from(v1, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? 'valid'
    : 'invalid';
}
