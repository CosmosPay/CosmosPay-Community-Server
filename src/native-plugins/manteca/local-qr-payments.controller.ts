import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AllowPublicKey } from '@/common/decorators/allow-public-key.decorator';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { ApiUpstream } from '@/common/decorators/api-upstream.decorator';
import { CurrentConsumer } from '@/common/decorators/current-consumer.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '@/common/dto/pagination.query.dto';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import {
  PreviewQrDto,
  QrPaymentParamsDto,
} from '@/native-plugins/manteca/dto/local-qr.dto';
import {
  QrPaymentEntity,
  QrPaymentListEntity,
} from '@/native-plugins/manteca/entities/local-qr.entity';
import { LocalQrPaymentsService } from '@/native-plugins/manteca/local-qr-payments.service';
import {
  QR_PAY_RATE_LIMIT,
  QR_PREVIEW_RATE_LIMIT,
} from '@/native-plugins/manteca/manteca.constants';

const PATH = '/v1/local-payments/qr-payments';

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
 * `/v1/local-payments/qr-payments`: a merchant's local QR or payment key
 * paid in local money from the verified person's stablecoin, through the
 * regional payments partner. Preview, then pay. One payment belongs to one
 * consumer and one network. The shared public key reaches these routes only
 * to be told `403 account_required`.
 */
@ApiTags('local-payments')
@Controller({ path: 'local-payments/qr-payments', version: '1' })
export class LocalQrPaymentsController {
  constructor(private readonly payments: LocalQrPaymentsService) {}

  @Post('preview')
  @RequirePermissions('offramp:write')
  @AllowPublicKey()
  @RateLimit(QR_PREVIEW_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Preview a QR or payment key',
    description:
      'Decodes a merchant’s QR or payment key and prices it: the merchant, what they receive in local money, and what it costs in your stablecoin, held until `expiresAt`. Nothing is paid: show it, then pay it with `POST /v1/local-payments/qr-payments/{id}/pay`. Needs an `active` verification. ' +
      '`422 amount_required` for a QR or key with no amount of its own (send `amount`), `400 payment_destination_invalid` for one that cannot be paid. The shared public key is refused with `403 account_required`.',
  })
  @ApiCreatedResponse({ type: QrPaymentEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.PaymentDestinationInvalid,
      ApiErrorCode.ProviderError,
    ],
    examples: {
      [ApiErrorCode.ProviderError]: {
        message:
          'The regional payments partner refused this payment: check the QR or key and the amount.',
        path: `${PATH}/preview`,
      },
    },
  })
  @Forbidden()
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.VerificationRequired],
  })
  @ApiErrorResponse({ status: 422, codes: [ApiErrorCode.AmountRequired] })
  @Unavailable()
  preview(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: PreviewQrDto,
  ) {
    return this.payments.preview(consumer, dto);
  }

  @Post(':id/pay')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('offramp:write')
  @AllowPublicKey()
  @RateLimit(QR_PAY_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Pay a previewed QR',
    description:
      'Pays a preview, once: calling it again answers the payment as it stands. The partner debits your stablecoin and pays the merchant; when the payment waits for it (`awaiting_deposit`), send the stablecoin to `deposit`. Follow it with `GET /v1/local-payments/qr-payments/{id}`. ' +
      '`409 payment_lock_expired` past `expiresAt` (preview it again). The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: QrPaymentEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.PaymentDestinationInvalid, ApiErrorCode.ProviderError],
    examples: {
      [ApiErrorCode.ProviderError]: {
        message:
          'The regional payments partner refused this payment: check the QR or key and the amount.',
        path: `${PATH}/cmi9a1b2c0001l70g3h4j5k6m/pay`,
      },
    },
  })
  @Forbidden()
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.PaymentLockExpired, ApiErrorCode.VerificationRequired],
  })
  @Unavailable()
  pay(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: QrPaymentParamsDto,
  ) {
    return this.payments.pay(consumer, params.id);
  }

  @Get()
  @RequirePermissions('offramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'List your QR payments',
    description:
      'Your QR payments on the key’s network, previews included, newest first, as last stored (read one to refresh it). The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: QrPaymentListEntity })
  @Forbidden()
  list(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Query() query: PaginationQueryDto,
  ) {
    return this.payments.list(consumer, { take: query.take, skip: query.skip });
  }

  @Get(':id')
  @RequirePermissions('offramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'Read one QR payment',
    description:
      'One of your QR payments on the key’s network, refreshed from the regional payments partner while it is under way (at most every 15 seconds; the last known state while the partner cannot be reached). Another account’s or network’s payment is a 404. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: QrPaymentEntity })
  @Forbidden()
  view(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: QrPaymentParamsDto,
  ) {
    return this.payments.view(consumer, params.id);
  }
}
