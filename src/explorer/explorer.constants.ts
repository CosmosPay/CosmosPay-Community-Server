import type { RateLimitPolicy } from '@/common/decorators/rate-limit.decorator';

/**
 * Tuning for `GET /v1/explorer/account`, the Cosmos Explorer's read of a
 * signed-in person's Cosmos Wallet wallets and recent activity.
 */

/**
 * The one header algorithm the explorer's tokens may carry. Its provider signs
 * with RS256 only, so nothing else is accepted, not even a token that verifies
 * under a key of another type the provider also publishes (`algorithms` in
 * `verifyIdToken`).
 */
export const EXPLORER_TOKEN_ALGORITHMS = ['RS256'] as const;

/**
 * Clock difference tolerated on `exp`, `nbf` and `iat`, both ways. Small: the
 * explorer refreshes its access tokens, so a token minutes past its expiry is
 * one nobody should still be holding.
 */
export const EXPLORER_TOKEN_SKEW_S = 30;

/**
 * How long a discovery or key-set fetch may take. The answer is cached
 * (`OIDC_JWKS_TTL_MS`), so this is paid about once per ten minutes, and a
 * provider slower than this is answered `503 provider_unavailable`.
 */
export const EXPLORER_OIDC_TIMEOUT_MS = 5_000;

/**
 * Activity events returned, newest first, across every product. Also what each
 * source is asked for, so the merge never drops an event that belongs in the
 * newest 50 because its source was cut short.
 */
export const EXPLORER_ACTIVITY_LIMIT = 50;

/** The `source` every wallet carries: where this service learned of it. */
export const EXPLORER_WALLET_SOURCE = 'cosmos-wallet';

/**
 * Per client address, as every `@Public()` route is budgeted. The explorer's
 * server is the caller, so unless it forwards the visitor's address in
 * `X-Forwarded-For` (Express trusts one hop and reads the rightmost entry), all
 * of its visitors share this one budget: generous for that reason, still a
 * ceiling on someone hammering the route with stolen or junk tokens.
 */
export const EXPLORER_ACCOUNT_RATE_LIMIT: RateLimitPolicy = {
  name: 'explorer:account',
  limit: 300,
  windowMs: 60 * 1000,
};
