import { Injectable, Logger } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  WALLET_APP_LOGO_PROOF_MAX_BYTES,
  WALLET_APP_LOGO_PROOF_PATH,
  WALLET_APP_LOGO_PROOF_TIMEOUT_MS,
} from '@/wallet-apps/wallet-apps.constants';
import { pinnedLookup } from '@/webhooks/webhook-http';
import {
  assertPublicWebhookUrl,
  DEFAULT_DNS_LOOKUP,
  type DnsLookupFn,
  type ValidatedWebhookDestination,
  WebhookUrlValidationError,
} from '@/webhooks/webhook-url.validator';

/** What the proof's host answered. */
export interface LogoProofResponse {
  status: number;
  body: string;
}

/**
 * The proof file's URL for a logo: the logo's own origin and
 * `WALLET_APP_LOGO_PROOF_PATH`. Null for a logo that cannot have one (not https,
 * credentials in it, not a URL).
 */
export function logoProofUrl(logoUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(logoUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return `${url.origin}${WALLET_APP_LOGO_PROOF_PATH}`;
}

/** Does a proof file name this app? `{ "walletApps": ["app_…", …] }`, exactly. */
export function proofNamesApp(body: string, appId: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const apps = (parsed as { walletApps?: unknown }).walletApps;
  return Array.isArray(apps) && apps.some((a) => a === appId);
}

/**
 * Proves that a logo's domain belongs to the app before the sign-in code email
 * shows the logo (`mailableLogoUrl`): the domain's owner publishes
 * `WALLET_APP_LOGO_PROOF_PATH` naming the app's id, and this reads it when the
 * developer saves the logo.
 *
 * The URL is the developer's, so the read is a webhook's in every way that matters:
 * the host must resolve to a public address (`assertPublicWebhookUrl`), the socket
 * connects to the address that was checked (`pinnedLookup`, no second resolution),
 * no redirect is followed, and the answer is bounded in time and size. A proof that
 * cannot be read is a logo left out of the email, never an error for the save.
 */
@Injectable()
export class WalletAppLogoProof {
  private readonly logger = new Logger(WalletAppLogoProof.name);
  private lookup: DnsLookupFn = DEFAULT_DNS_LOOKUP;

  /** Test seam: replace the DNS resolver. */
  replaceDnsLookup(lookup: DnsLookupFn): void {
    this.lookup = lookup;
  }

  /** The logo's origin when its proof names `appId`; null otherwise. Never throws. */
  async verify(logoUrl: string, appId: string): Promise<string | null> {
    const proofUrl = logoProofUrl(logoUrl);
    if (!proofUrl) return null;
    const origin = new URL(proofUrl).origin;
    try {
      const destination = await assertPublicWebhookUrl(proofUrl, this.lookup);
      const { status, body } = await this.read(proofUrl, destination);
      if (status === 200 && proofNamesApp(body, appId)) return origin;
      this.logger.log(
        `Logo proof for ${appId} at ${JSON.stringify(origin)}: status ${status}, the app is not named`,
      );
      return null;
    } catch (error) {
      const reason =
        error instanceof WebhookUrlValidationError
          ? (error.detail ?? error.message)
          : error instanceof Error
            ? error.message
            : String(error);
      this.logger.log(
        `Logo proof for ${appId} at ${JSON.stringify(origin)} not read: ${reason}`,
      );
      return null;
    }
  }

  /**
   * GET the proof from the address that was checked. Redirects are never followed
   * (`https.request` does not follow them): a 3xx is a proof not found.
   */
  read(
    url: string,
    destination: ValidatedWebhookDestination,
  ): Promise<LogoProofResponse> {
    const target = new URL(url);
    return new Promise<LogoProofResponse>((resolve, reject) => {
      const req = httpsRequest(
        {
          protocol: 'https:',
          // The name for `Host`, SNI and the certificate; the socket goes to the
          // checked address (`lookup`).
          host: destination.hostname,
          servername: destination.hostname,
          port: destination.port,
          path: `${target.pathname}${target.search}`,
          method: 'GET',
          // Named like every other outbound call (`requestUpstreamJson`): a CDN in
          // front of the developer's site may refuse a request with no user agent.
          headers: {
            accept: 'application/json',
            'user-agent': 'CosmosPay/1.0',
          },
          signal: AbortSignal.timeout(WALLET_APP_LOGO_PROOF_TIMEOUT_MS),
          lookup: pinnedLookup(destination),
          agent: false,
        },
        (res: IncomingMessage) => {
          const chunks: Buffer[] = [];
          let total = 0;
          let settled = false;
          const fail = (error: Error): void => {
            if (settled) return;
            settled = true;
            res.destroy();
            reject(error);
          };
          res.on('data', (chunk: Buffer | string) => {
            if (settled) return;
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += bytes.length;
            if (total > WALLET_APP_LOGO_PROOF_MAX_BYTES) {
              fail(new Error('the proof file is too large'));
              return;
            }
            chunks.push(bytes);
          });
          res.on('end', () => {
            if (settled) return;
            settled = true;
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
          // A body cut short is no proof: only a whole file is read.
          res.on('close', () =>
            fail(new Error('the proof file was cut short')),
          );
          res.on('error', fail);
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
}
