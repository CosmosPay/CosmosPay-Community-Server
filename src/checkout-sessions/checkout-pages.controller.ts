import { Controller, Get, Header, Param } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CHECKOUT_PAGE_READ_RATE_LIMIT } from '@/checkout-sessions/checkout-sessions.constants';
import { CheckoutSessionsService } from '@/checkout-sessions/checkout-sessions.service';
import { PublicCheckoutSessionEntity } from '@/checkout-sessions/entities/checkout-session.entity';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { ApiErrorCode } from '@/common/errors/api-error';

/**
 * `GET /v1/payment-links/checkout-sessions/{id}`: what the hosted checkout
 * page reads to show a buyer their purchase and the ways to pay it.
 * `@Public()`, under `/v1/payment-links/`, whose keyless gateway route
 * already exists (the gateway serves a keyless read as a prefix route, as for
 * `/v1/payment-links/fiat/`); budgeted per client address, never cached. The
 * session's uuid is the capability.
 */
@ApiTags('checkout-pages')
@Controller({ path: 'payment-links/checkout-sessions', version: '1' })
export class CheckoutPagesController {
  constructor(private readonly sessions: CheckoutSessionsService) {}

  @Get(':id')
  @Public()
  @RateLimit(CHECKOUT_PAGE_READ_RATE_LIMIT)
  // The status changes while the page is open.
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Read a checkout session as its buyer sees it (no API key)',
    description:
      'For the hosted checkout page: what the buyer pays, the ways to pay it (`methods`, each with its page) and where to send them after (`successUrl`, `cancelUrl`), with the live status to poll. Called without an API key: the session’s id is the capability. ' +
      'Nothing about the merchant’s account, wallet or `reference` is returned. Answered with `Cache-Control: no-store` and budgeted per client address.',
  })
  @ApiParam({
    name: 'id',
    description: 'The checkout session id (a uuid).',
    example: '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10',
  })
  @ApiOkResponse({ type: PublicCheckoutSessionEntity })
  @ApiErrorResponse({
    status: 404,
    codes: [ApiErrorCode.NotFound],
    description: 'No checkout session has this id.',
    examples: {
      [ApiErrorCode.NotFound]: {
        summary: 'No checkout session has this id',
        message: 'Checkout session not found',
        path: '/v1/payment-links/checkout-sessions/0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10',
      },
    },
  })
  findOne(@Param('id') id: string) {
    return this.sessions.findPublic(id);
  }
}
