/**
 * Budget for one send. The person is watching a "sending code" spinner, and the
 * caller turns a failure into a refused sign-in they can retry — a slow answer
 * is worse than a fast no.
 */
export const DEFAULT_MAIL_TIMEOUT_MS = 15_000;

/**
 * SMTP submission port. With `MAIL_SMTP_SECURE=false` the session starts in
 * plain text and upgrades with STARTTLS when the server offers it; the
 * self-hosted Postfix is reached on loopback and offers none.
 */
export const DEFAULT_MAIL_SMTP_PORT = 587;

/**
 * Minutes quoted in the copy when the expiry will not parse. Only the wording
 * depends on it: the row that checks the code has its own expiry.
 */
export const FALLBACK_CODE_MINUTES = 15;
