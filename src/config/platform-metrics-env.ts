import { StrKey } from '@stellar/stellar-sdk';

/**
 * Boot-time rules for the platform metrics (`src/platform-metrics/`).
 *
 * `PLATFORM_METRICS_STELLAR_WALLETS` adds the team's and the treasury's Stellar
 * wallets to the set whose on-chain movements are counted. A typo there would
 * silently count nothing for that wallet, so every entry must be a valid account
 * key (`G...`). `PLATFORM_METRICS_CLOUDFLARE_ZONES` entries are a zone name, or
 * `name:zoneId` to skip the lookup; a malformed one is refused for the same
 * reason. Neither value is ever printed: the messages name the variable and the
 * position only.
 *
 * Reads the RAW environment, like `identity-env.ts`.
 */

const ZONE_NAME_RE = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;
const ZONE_ID_RE = /^[0-9a-f]{32}$/i;

function entries(raw: unknown): string[] {
  return (typeof raw === 'string' ? raw : '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** A zone entry as `{ name, id }` (id null when it is to be looked up), or null when malformed. */
export function parseWebZone(
  entry: string,
): { name: string; id: string | null } | null {
  const [name, id, extra] = entry.split(':').map((part) => part.trim());
  if (extra !== undefined || !ZONE_NAME_RE.test(name)) return null;
  if (id === undefined) return { name: name.toLowerCase(), id: null };
  return ZONE_ID_RE.test(id)
    ? { name: name.toLowerCase(), id: id.toLowerCase() }
    : null;
}

/** Refuses a wallet list or zone list with an entry that cannot be what it claims. */
export function assertPlatformMetricsConfigConsistent(
  env: Record<string, unknown>,
): void {
  entries(env.PLATFORM_METRICS_STELLAR_WALLETS).forEach((wallet, i) => {
    if (!StrKey.isValidEd25519PublicKey(wallet)) {
      throw new Error(
        `PLATFORM_METRICS_STELLAR_WALLETS entry ${i + 1} is not a Stellar account address (G...).`,
      );
    }
  });
  entries(env.PLATFORM_METRICS_CLOUDFLARE_ZONES).forEach((zone, i) => {
    if (!parseWebZone(zone)) {
      throw new Error(
        `PLATFORM_METRICS_CLOUDFLARE_ZONES entry ${i + 1} must be a zone name or name:zoneId (32 hex characters).`,
      );
    }
  });
}
