import { Controller, Get, Header, Headers } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { ApiErrorCode } from '@/common/errors/api-error';
import { ExplorerAccountEntity } from '@/explorer/entities/explorer-account.entity';
import { ExplorerAccountService } from '@/explorer/explorer-account.service';
import type { ExplorerAccount } from '@/explorer/explorer-account';
import { EXPLORER_ACCOUNT_RATE_LIMIT } from '@/explorer/explorer.constants';
import { EXPLORER_TOKEN_SCHEME } from '@/swagger';

const PATH = '/v1/explorer/account';

/**
 * `/v1/explorer`: what the Cosmos Explorer (a separate app) reads about the
 * person signed in to it.
 *
 * `@Public()` to the gateway on purpose: the explorer's server calls this
 * service directly, with no API key, and the caller's authority is the
 * explorer's own access token, which `ExplorerTokenService` verifies itself.
 * There is no consumer here (`ApisixGuard` drops any the client names), the
 * budget is per client address, and the answer is never cached anywhere.
 */
@ApiTags('explorer')
@Controller({ path: 'explorer', version: '1' })
export class ExplorerController {
  constructor(private readonly accounts: ExplorerAccountService) {}

  @Get('account')
  @Public()
  @RateLimit(EXPLORER_ACCOUNT_RATE_LIMIT)
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth(EXPLORER_TOKEN_SCHEME)
  @ApiOperation({
    summary:
      "The signed-in explorer user's Cosmos Wallet wallets and latest activity",
    description:
      "Called by the explorer's server with `Authorization: Bearer <access token>` " +
      'from its own sign-in, and no API key: the token must be RS256, signed by ' +
      "the provider's published keys, for the configured issuer and the " +
      "explorer's client id, and inside its lifetime, or the answer is " +
      '`401 invalid_token` whatever failed. The account is found by the ' +
      "token's email only when `email_verified` is true; otherwise, or with no " +
      'account, both lists are empty. Activity is the latest 50 records the ' +
      "account's own API keys wrote, across products, newest first.",
  })
  @ApiOkResponse({
    type: ExplorerAccountEntity,
    headers: {
      'Cache-Control': {
        description: 'Always `no-store`: one person’s data, read live.',
        schema: { type: 'string', example: 'no-store' },
      },
    },
  })
  @ApiErrorResponse({
    status: 401,
    codes: [ApiErrorCode.InvalidToken],
    description:
      '`invalid_token`: the bearer token is missing, malformed, not RS256, not ' +
      "signed by the provider's keys, for another issuer or audience, or " +
      'expired. Sign in again.',
  })
  @ApiErrorResponse({
    status: 503,
    codes: [
      ApiErrorCode.ExplorerLinkDisabled,
      ApiErrorCode.ProviderUnavailable,
    ],
    description:
      '`explorer_link_disabled`: this deployment has no explorer sign-in ' +
      "configured. `provider_unavailable`: the sign-in provider's keys could " +
      'not be read; retry shortly.',
    examples: {
      [ApiErrorCode.ProviderUnavailable]: {
        summary: "The sign-in provider's keys could not be read",
        message: 'The sign-in provider could not be reached. Retry shortly.',
        path: PATH,
      },
    },
  })
  account(
    @Headers('authorization') authorization: string | undefined,
  ): Promise<ExplorerAccount> {
    return this.accounts.read(authorization);
  }
}
