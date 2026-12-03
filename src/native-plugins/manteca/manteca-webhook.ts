import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { StellarNetwork } from '@/config/configuration';
import {
  MANTECA_EVENT_NAME_MAX,
  MANTECA_SIGNATURE_RE,
} from '@/native-plugins/manteca/manteca.constants';

/**
 * The provider's webhook, read: its signature, its envelope and a delivery's
 * identity. Pure.
 *
 * The provider documents the signature two ways that need not agree: as the
 * hex HMAC-SHA256 of the body, and (in its own sample) as the HMAC of the
 * parsed body serialized again with every object's keys sorted. Both are
 * accepted, each compared in constant time; a delivery that matches neither
 * is refused. Neither form is weaker than the other: both are a MAC under the
 * same secret over the same content.
 */

const NETWORKS: readonly StellarNetwork[] = ['public', 'testnet'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * JSON with every object's keys in code-unit order, at every depth: what the
 * provider signs (its sample uses `fast-json-stable-stringify`, which this
 * reproduces for values `JSON.parse` can return).
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function macEquals(content: Buffer, given: Buffer, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(content).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Whether `signature` is the hex HMAC-SHA256, under `secret`, of `raw` or of
 * its key-sorted serialization. Both forms are always computed, so the time
 * taken does not say which one matched.
 */
export function signatureMatches(
  raw: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signature || !MANTECA_SIGNATURE_RE.test(signature.trim())) {
    return false;
  }
  const given = Buffer.from(signature.trim().toLowerCase(), 'hex');
  let sorted: Buffer | null;
  try {
    sorted = Buffer.from(
      stableStringify(JSON.parse(raw.toString('utf8'))),
      'utf8',
    );
  } catch {
    sorted = null;
  }
  const overRaw = macEquals(raw, given, secret);
  const overSorted = sorted !== null && macEquals(sorted, given, secret);
  return overRaw || overSorted;
}

/**
 * The network whose webhook secret signed `raw`, or null: every configured
 * secret is checked (never stopping early on a match), and the one that
 * verifies decides which network's records the delivery may touch.
 */
export function verifyingNetwork(
  raw: Buffer,
  signature: string | undefined,
  secrets: Readonly<Record<StellarNetwork, string>>,
): StellarNetwork | null {
  let found: StellarNetwork | null = null;
  for (const network of NETWORKS) {
    if (signatureMatches(raw, signature, secrets[network]) && !found) {
      found = network;
    }
  }
  return found;
}

/**
 * A delivery's identity: the SHA-256 of its body. The provider's envelope has
 * no id of its own, and it retries with the same payload, so the same body is
 * the same delivery. Two distinct deliveries cannot share a body: each
 * carries the record's `updatedAt`.
 */
export function deliveryId(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** A delivery's envelope: `{ event, data }`. */
export interface MantecaEnvelope {
  event: string;
  data: Record<string, unknown>;
}

/** The envelope of a parsed body, or null when it has no usable event name. */
export function readEnvelope(body: unknown): MantecaEnvelope | null {
  if (!isObject(body)) return null;
  const event = typeof body.event === 'string' ? body.event.trim() : '';
  if (
    event === '' ||
    event.length > MANTECA_EVENT_NAME_MAX ||
    !/^[A-Z][A-Z0-9_]*$/.test(event)
  ) {
    return null;
  }
  return { event, data: isObject(body.data) ? body.data : {} };
}

/**
 * The user a user event reports: `data.user` when the event nests it (as
 * `USER_ONBOARDING_UPDATE` does), else `data` itself.
 */
export function eventUser(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return isObject(data.user) ? data.user : data;
}

/**
 * The key names of `data`, one level into its objects, never a value: what a
 * log may say about a payload it could not use.
 */
export function keyNames(data: Record<string, unknown>): string {
  return (
    Object.entries(data)
      .map(([key, value]) =>
        isObject(value) ? `${key}{${Object.keys(value).join(',')}}` : key,
      )
      .join(', ') || '(none)'
  );
}
