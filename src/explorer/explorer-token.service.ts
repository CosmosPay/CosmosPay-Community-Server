import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { peekHeader, type IdTokenClaims } from '@/common/oidc/oidc-core';
import { OidcService } from '@/common/oidc/oidc.service';
import type { AppConfig } from '@/config/configuration';
import {
  EXPLORER_OIDC_TIMEOUT_MS,
  EXPLORER_TOKEN_ALGORITHMS,
  EXPLORER_TOKEN_SKEW_S,
} from '@/explorer/explorer.constants';

/** `Authorization: Bearer <token>`, the token alone, or null. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer[ \t]+([A-Za-z0-9._~+/=-]+)[ \t]*$/i.exec(header ?? '');
  return match ? match[1] : null;
}

/**
 * Checks the Cosmos Explorer's access tokens: a JWT its OpenID provider signed
 * for the explorer's own client, presented by the explorer's server.
 *
 * The route that calls this is `@Public()`: no gateway, no API key, so this
 * token is the whole of the caller's authority. Everything that would let a
 * token minted for something else pass is refused, all as the same
 * `401 invalid_token` so a caller learns nothing about which check failed:
 * an algorithm other than RS256 (`none` and every HMAC included), a key the
 * provider does not publish, a bad signature, another issuer, another audience,
 * past `exp` or before `nbf` beyond a small skew. The signature check is
 * `OidcService`'s: the provider's key set, cached, refetched once for an unseen
 * `kid` (rotation) and at most once a minute.
 *
 * An unverified email is NOT refused here: the token is genuine, and the caller
 * gets an empty account (`ExplorerAccountService`), never one looked up by an
 * address its owner did not prove.
 */
@Injectable()
export class ExplorerTokenService {
  private readonly logger = new Logger(ExplorerTokenService.name);

  constructor(
    private readonly oidc: OidcService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /** The token's claims, or a thrown `ApiError` (401 / 503). */
  async verify(authorization: string | undefined): Promise<IdTokenClaims> {
    const { oidcIssuer, oidcClientId } = this.config.get('explorer', {
      infer: true,
    });
    if (!oidcIssuer || !oidcClientId) {
      throw ApiError.unavailable(
        ApiErrorCode.ExplorerLinkDisabled,
        'The explorer account link is not enabled on this deployment.',
      );
    }

    const token = bearerToken(authorization);
    // Junk is refused before anything is fetched: an unknown header must not
    // be what makes this service call the provider.
    const header = token ? peekHeader(token) : null;
    if (
      !token ||
      !header ||
      !(EXPLORER_TOKEN_ALGORITHMS as readonly string[]).includes(header.alg)
    ) {
      this.logger.warn(
        'explorer token refused: missing, malformed or not RS256',
      );
      throw invalidToken();
    }

    let result;
    try {
      result = await this.oidc.verify(
        token,
        {
          issuer: oidcIssuer,
          audiences: [oidcClientId],
          algorithms: EXPLORER_TOKEN_ALGORITHMS,
          skewSeconds: EXPLORER_TOKEN_SKEW_S,
          allowUnverifiedEmail: true,
        },
        EXPLORER_OIDC_TIMEOUT_MS,
      );
    } catch (error) {
      this.logger.warn(
        `explorer token: the provider's keys could not be read: ${String(error)}`,
      );
      throw ApiError.unavailable(
        ApiErrorCode.ProviderUnavailable,
        'The sign-in provider could not be reached. Retry shortly.',
      );
    }
    if (!result.ok) {
      // The reason is the operator's, never the caller's.
      this.logger.warn(`explorer token refused: ${result.error}`);
      throw invalidToken();
    }
    return result.claims;
  }
}

function invalidToken(): ApiError {
  return ApiError.unauthorized(
    ApiErrorCode.InvalidToken,
    'The access token is missing, invalid or expired. Sign in again.',
  );
}
