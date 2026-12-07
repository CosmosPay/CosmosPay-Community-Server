import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import {
  CCTP_SUBMIT_TOKEN_KEY_LABEL,
  CCTP_SUBMIT_TOKEN_KEY_SALT,
} from '@/cctp/cctp.constants';

/**
 * The token that lets `POST /v1/cctp/transfers/submit` relay a transaction:
 * a MAC of the consumer and the transaction's hash, handed out by the create
 * route with the transaction it built. Nothing is stored, so the relay rule
 * ("a submit route relays only a transaction this service built, for the same
 * consumer") holds without a table: a transaction nobody here built, or one
 * built for another consumer, has no token that matches.
 *
 * The hash covers the whole transaction but its signatures, so the signed
 * envelope a wallet sends back hashes to the same value the token was made for.
 */

/** HKDF-SHA256 of the gateway secret, labelled for this one use. */
export function submitTokenKey(secret: string): Buffer {
  if (!secret) throw new Error('submit tokens need a non-empty secret');
  return Buffer.from(
    hkdfSync(
      'sha256',
      secret,
      CCTP_SUBMIT_TOKEN_KEY_SALT,
      CCTP_SUBMIT_TOKEN_KEY_LABEL,
      32,
    ),
  );
}

/** `base64url(HMAC-SHA256(key, "<consumer>:<txHash>"))`: 43 characters. */
export function submitToken(
  key: Buffer,
  consumer: string,
  txHash: string,
): string {
  return createHmac('sha256', key)
    .update(`${consumer}:${txHash}`)
    .digest('base64url');
}

/** Whether `presented` is that token, compared in constant time. */
export function submitTokenMatches(
  key: Buffer,
  consumer: string,
  txHash: string,
  presented: string | undefined,
): boolean {
  if (!presented) return false;
  const expected = Buffer.from(submitToken(key, consumer, txHash), 'utf8');
  const given = Buffer.from(presented, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
