import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AllowPublicKey } from '@/common/decorators/allow-public-key.decorator';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { ApiUpstream } from '@/common/decorators/api-upstream.decorator';
import { CurrentConsumer } from '@/common/decorators/current-consumer.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '@/common/dto/pagination.query.dto';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { headerValue } from '@/common/request-header';
import {
  OpenRampDto,
  RampParamsDto,
  RampQuoteQueryDto,
} from '@/native-plugins/manteca/dto/local-ramp.dto';
import {
  RampEntity,
  RampListEntity,
  RampQuoteEntity,
} from '@/native-plugins/manteca/entities/local-ramp.entity';
import { LocalRampsService } from '@/native-plugins/manteca/local-ramps.service';
import {
  RAMP_QUOTE_RATE_LIMIT,
  RAMP_RATE_LIMIT,
} from '@/native-plugins/manteca/manteca.constants';
import { resolveIdempotencyKey } from '@/stellar/stellar-operation-policy';

const PATH = '/v1/local-payments/ramps';

/** The 403s these routes return: the gateway's and the shared public key's. */
const Forbidden = () =>
  ApiErrorResponse({
    status: 403,
    codes: [
      ApiErrorCode.InsufficientScope,
      ApiErrorCode.GatewayRequired,
      ApiErrorCode.AccountRequired,
    ],
    examples: {
      [ApiErrorCode.AccountRequired]: {
        message:
          'Local payments need a Cosmos Pay account: sign in to use your own API key.',
        path: PATH,
      },
    },
  });

/** The 503s of a route that calls the partner. */
const Unavailable = () =>
  ApiErrorResponse({
    status: 503,
    codes: [ApiErrorCode.LocalPaymentsUnavailable, ApiErrorCode.Misconfigured],
    examples: {
      [ApiErrorCode.Misconfigured]: {
        message: 'Local payments are not available on this deployment.',
        path: PATH,
      },
    },
  });

/**
 * `/v1/local-payments/ramps`: purchases and sales of stablecoins for local
 * money, for the verified account holder, run by the regional payments
 * partner. One ramp belongs to one consumer and one network. The shared
 * public key reaches these routes only to be told `403 account_required`.
 */
@ApiTags('local-payments')
@Controller({ path: 'local-payments/ramps', version: '1' })
export class LocalRampsController {
  constructor(private readonly ramps: LocalRampsService) {}

  @Get('quote')
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @RateLimit(RAMP_QUOTE_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Price a purchase or a sale',
    description:
      'The regional payments partner’s current price for the pair, with your fees once you started a verification, and the other side of the order (`fiatAmount`, `tokenAmount`). Indicative: the order prices again when it runs. ' +
      '`400 validation_failed` for a pair the partner does not price right now. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: RampQuoteEntity })
  @Forbidden()
  @Unavailable()
  quote(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Query() query: RampQuoteQueryDto,
  ) {
    return this.ramps.quote(consumer, query);
  }

  @Post()
  @RequirePermissions('onramp:write')
  @AllowPublicKey()
  @RateLimit(RAMP_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Open a purchase or a sale',
    description:
      'A purchase (`side: buy`) delivers the stablecoin on `network` to `address` once your local money arrives at `deposit`; a sale (`side: sell`) pays local money to your own account (`payout`) once the stablecoin arrives at `deposit`. Needs an `active` verification (`409 verification_required`). ' +
      'The same `Idempotency-Key` with the same terms answers the ramp it opened; with other terms it is `409 idempotency_conflict`. Follow it with `GET /v1/local-payments/ramps/{id}`. The shared public key is refused with `403 account_required`.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Optional. A retry with the same key and the same terms answers the stored ramp; the same key with other terms is 409 idempotency_conflict.',
    example: 'buy-2026-12-03-001',
  })
  @ApiCreatedResponse({ type: RampEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.ValidationFailed, ApiErrorCode.ProviderError],
    examples: {
      [ApiErrorCode.ProviderError]: {
        message:
          'The regional payments partner refused this order: check the amount, the network and the account.',
        path: PATH,
      },
    },
  })
  @Forbidden()
  @ApiErrorResponse({
    status: 409,
    codes: [
      ApiErrorCode.VerificationRequired,
      ApiErrorCode.IdempotencyConflict,
    ],
    examples: {
      [ApiErrorCode.IdempotencyConflict]: {
        message:
          'This Idempotency-Key was already used for a different ramp. Use a new key for a new request.',
        path: PATH,
      },
    },
  })
  @Unavailable()
  open(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: OpenRampDto,
    // Read via @Req so Swagger does not emit a second `idempotency-key` parameter.
    @Req() req: Request,
  ) {
    return this.ramps.open(
      consumer,
      dto,
      resolveIdempotencyKey(headerValue(req, 'idempotency-key')),
    );
  }

  @Get()
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'List your purchases and sales',
    description:
      'Your ramps on the key’s network, newest first, as last stored (a list never asks the partner; read one to refresh it). The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: RampListEntity })
  @Forbidden()
  list(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Query() query: PaginationQueryDto,
  ) {
    return this.ramps.list(consumer, { take: query.take, skip: query.skip });
  }

  @Get(':id')
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'Read one purchase or sale',
    description:
      'One of your ramps on the key’s network, refreshed from the regional payments partner while it is open (at most every 15 seconds; the last known state while the partner cannot be reached). Another account’s or network’s ramp is a 404. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: RampEntity })
  @Forbidden()
  view(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: RampParamsDto,
  ) {
    return this.ramps.view(consumer, params.id);
  }
}
