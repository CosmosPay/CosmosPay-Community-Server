import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type CctpMessageView,
  feeTermsFrom,
  messageViewFrom,
} from '@/cctp/cctp-iris';
import type { CctpFeeTerms } from '@/cctp/cctp-burn';
import {
  CCTP_FEE_TABLE_TTL_MS,
  CCTP_IRIS_CACHE_MAX_ENTRIES,
  CCTP_MESSAGE_TTL_MS,
  CCTP_SOURCE_DOMAIN,
} from '@/cctp/cctp.constants';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { requestUpstreamJson, UpstreamNotFound } from '@/common/upstream-http';
import type { AppConfig } from '@/config/configuration';

/**
 * The one way this service reaches the USDC bridge's attestation API (Circle's
 * Iris, `CCTP_IRIS_API_URL`, public and keyless): the forwarding fee table
 * and a burn's message. Feature code never builds an Iris URL.
 *
 * Every request is one this service composed, so a 400 from Iris is not
 * something the caller can change: it is a 502 here, like its 5xx.
 *
 * Answers are reused briefly ({@link CCTP_FEE_TABLE_TTL_MS},
 * {@link CCTP_MESSAGE_TTL_MS}): Iris blocks an address that asks more than 35
 * times a second, and every wallet's quotes and status reads leave from this
 * service's. Only answers are kept, never a failure.
 */
@Injectable()
export class IrisClient {
  private readonly logger = new Logger(IrisClient.name);
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  /**
   * The forwarding fee terms from Stellar to `domain`. With `recipientSetup`
   * the relayer also creates the recipient's USDC token account (Solana), and
   * the table prices that in.
   */
  async feeTerms(
    domain: number,
    recipientSetup: boolean,
  ): Promise<CctpFeeTerms> {
    const query = recipientSetup
      ? '?forward=true&includeRecipientSetup=true'
      : '?forward=true';
    const payload = await this.cached(
      `/v2/burn/USDC/fees/${CCTP_SOURCE_DOMAIN}/${domain}${query}`,
      CCTP_FEE_TABLE_TTL_MS,
    );
    try {
      return feeTermsFrom(payload);
    } catch (err) {
      this.logger.error(
        `Circle Iris fee table 27 -> ${domain}: ${(err as Error).message}`,
      );
      throw ApiError.badGateway(
        ApiErrorCode.ProviderError,
        'The USDC bridge does not price a forwarded transfer to this network right now. Retry shortly.',
      );
    }
  }

  /**
   * The message a Stellar transaction sent (its hash: 64 lowercase hex, no
   * `0x`), or null when the API has none yet: it answers 404 until it has
   * seen the burn.
   */
  async message(txHash: string): Promise<CctpMessageView | null> {
    const payload = await this.cached(
      `/v2/messages/${CCTP_SOURCE_DOMAIN}?transactionHash=${encodeURIComponent(txHash)}`,
      CCTP_MESSAGE_TTL_MS,
      true,
    );
    return payload === null ? null : messageViewFrom(payload);
  }

  /** `get`, reusing an answer younger than `ttlMs`. */
  private async cached(
    path: string,
    ttlMs: number,
    notFoundIsNull = false,
  ): Promise<unknown> {
    const now = Date.now();
    const hit = this.cache.get(path);
    if (hit && now - hit.at < ttlMs) return hit.value;
    const value = await this.get(path, notFoundIsNull);
    this.cache.delete(path);
    this.cache.set(path, { at: now, value });
    while (this.cache.size > CCTP_IRIS_CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return value;
  }

  private async get(path: string, notFoundIsNull = false): Promise<unknown> {
    const cctp = this.config.get('cctp', { infer: true });
    try {
      return await requestUpstreamJson<unknown>(
        {
          provider: 'Circle Iris',
          service: 'the USDC bridge',
          // Iris takes no key; a 401 or 403 would name this instead.
          keyEnv: 'no key (the attestation API is public)',
          method: 'GET',
          url: `${cctp.irisApiUrl}${path}`,
          timeoutMs: cctp.irisTimeoutMs,
        },
        this.logger,
      );
    } catch (err) {
      if (err instanceof UpstreamNotFound) {
        if (notFoundIsNull) return null;
        throw ApiError.badGateway(
          ApiErrorCode.ProviderError,
          'The USDC bridge does not serve this route right now. Retry shortly.',
        );
      }
      if (
        err instanceof ApiError &&
        err.code === ApiErrorCode.ProviderError &&
        err.getStatus() === 400
      ) {
        throw ApiError.badGateway(
          ApiErrorCode.ProviderError,
          'The USDC bridge refused a request this service composed. Retry shortly.',
        );
      }
      throw err;
    }
  }
}
