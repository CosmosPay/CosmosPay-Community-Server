import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CheckoutSessionsService } from '@/checkout-sessions/checkout-sessions.service';
import {
  CheckoutSessionParamsDto,
  CreateCheckoutSessionDto,
} from '@/checkout-sessions/dto/create-checkout-session.dto';
import {
  CheckoutSessionEntity,
  CheckoutSessionListEntity,
} from '@/checkout-sessions/entities/checkout-session.entity';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { ApiUpstream } from '@/common/decorators/api-upstream.decorator';
import { CurrentConsumer } from '@/common/decorators/current-consumer.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '@/common/dto/pagination.query.dto';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { headerValue } from '@/common/request-header';

/**
 * `/v1/checkout/sessions`: a purchase to be paid to the merchant's wallet,
 * offered to the buyer in every way the merchant can be paid, and reported
 * with one webhook (`CHECKOUT_SESSION_COMPLETED`). Thin: validation, scopes,
 * one service call each. The shared public key is refused by the gateway.
 */
@ApiTags('checkout-sessions')
@Controller({ path: 'checkout/sessions', version: '1' })
export class CheckoutSessionsController {
  constructor(private readonly sessions: CheckoutSessionsService) {}

  @Post()
  @RequirePermissions('payments:write')
  @ApiOperation({
    summary: 'Create a checkout session',
    description:
      'Creates a purchase to be paid to your wallet (`destination` on `chain`, in `amount` of the asset) and the payment intent behind its `crypto` method: send the buyer to `url`. ' +
      'It ends `completed` when paid, with `CHECKOUT_SESSION_COMPLETED`, or `expired` at `expiresAt` (never later than its payment intent), with `CHECKOUT_SESSION_EXPIRED`; a payment that still lands after that completes it. ' +
      'The same `Idempotency-Key` with the same terms answers the same session, with other terms `409 idempotency_conflict`.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Optional, at most 128 characters. A retry with the same key and the same terms returns the same session; other terms are 409 idempotency_conflict.',
    example: 'order_1234',
  })
  @ApiCreatedResponse({ type: CheckoutSessionEntity })
  // Its payment intent reads a token's decimals from the chain off Stellar,
  // and the cross-chain route's token list on the networks paid through deposits.
  @ApiUpstream('Solana', 'Monad', 'Arc', 'Cross-chain route')
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.InvalidAmount,
      ApiErrorCode.NetworkUnsupported,
      ApiErrorCode.AssetUnsupported,
    ],
    description:
      '`validation_failed`: the body failed validation (an address for another network, an http URL, a description on more than one line). `invalid_amount`: more decimals than the asset has, or not above zero. ' +
      '`network_unsupported` and `asset_unsupported`: as `POST /v1/payment-intents/pay` answers them for the same network and asset.',
  })
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.IdempotencyConflict],
    examples: {
      [ApiErrorCode.IdempotencyConflict]: {
        message:
          'This Idempotency-Key was already used for a checkout session with other terms.',
        path: '/v1/checkout/sessions',
      },
    },
  })
  @ApiErrorResponse({
    status: 503,
    codes: [ApiErrorCode.ProviderUnavailable, ApiErrorCode.Misconfigured],
    description:
      '`provider_unavailable`: a chain node or the cross-chain route is down; retry with the same `Idempotency-Key`. `misconfigured`: as `POST /v1/payment-intents/pay`.',
  })
  create(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: CreateCheckoutSessionDto,
    // Read via @Req so Swagger does not emit a second, required parameter.
    @Req() req: Request,
  ) {
    return this.sessions.create(
      consumer,
      dto,
      headerValue(req, 'idempotency-key'),
    );
  }

  @Get()
  @RequirePermissions('payments:read')
  @ApiOperation({
    summary: 'List your checkout sessions',
    description:
      'Your checkout sessions on the key’s network, newest first, as stored (read one to see a payment that just landed). Paginated with `take` and `skip`.',
  })
  @ApiOkResponse({ type: CheckoutSessionListEntity })
  findAll(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Query() query: PaginationQueryDto,
  ) {
    return this.sessions.findAll(consumer, {
      take: query.take,
      skip: query.skip,
    });
  }

  @Get(':id')
  @RequirePermissions('payments:read')
  @ApiOperation({
    summary: 'Read one checkout session',
    description:
      'One of your checkout sessions on the key’s network, completed first if its payment intent settled (and `CHECKOUT_SESSION_COMPLETED` sent). Another account’s or network’s is a 404.',
  })
  @ApiOkResponse({ type: CheckoutSessionEntity })
  findOne(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: CheckoutSessionParamsDto,
  ) {
    return this.sessions.findOne(consumer, params.id);
  }

  @Post(':id/expire')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('payments:write')
  @ApiOperation({
    summary: 'Expire a checkout session',
    description:
      'Ends an open session before its time (the order was cancelled): cancels its payment intent so it can no longer be paid, marks it `expired` and sends `CHECKOUT_SESSION_EXPIRED`. A session already paid answers `completed`, and one already expired, as it stands.',
  })
  @ApiOkResponse({ type: CheckoutSessionEntity })
  expire(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: CheckoutSessionParamsDto,
  ) {
    return this.sessions.expire(consumer, params.id);
  }
}
