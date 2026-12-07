import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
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
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import {
  DocumentUploadDto,
  StartVerificationDto,
} from '@/native-plugins/manteca/dto/local-verification.dto';
import {
  DocumentUploadEntity,
  VerificationEntity,
} from '@/native-plugins/manteca/entities/local-verification.entity';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import {
  DOCUMENT_RATE_LIMIT,
  VERIFICATION_RATE_LIMIT,
} from '@/native-plugins/manteca/manteca.constants';

const PATH = '/v1/local-payments/verification';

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

/** The 503s of a route that calls the partner: the deployment cannot, or the partner will not right now. */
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
 * `/v1/local-payments/verification`: the account holder's identity
 * verification at the regional payments partner, which every local payment
 * (ramps, QR payments, accounts) needs first. One per consumer and network.
 * The shared public key reaches these routes only to be told
 * `403 account_required`: every anonymous wallet is that one consumer, and a
 * verification is one person's.
 */
@ApiTags('local-payments')
@Controller({ path: 'local-payments/verification', version: '1' })
export class LocalVerificationController {
  constructor(private readonly verifications: LocalVerificationService) {}

  @Get()
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'Read your identity verification',
    description:
      'Where your verification stands on the key’s network: `none` until you start one, `onboarding` with the required tasks still `pendingTasks`, `active` once you may operate, or `inactive`. ' +
      'Refreshed from the regional payments partner at most every 30 seconds; while the partner cannot be reached the last known state is answered. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: VerificationEntity })
  @Forbidden()
  view(@CurrentConsumer() consumer: GatewayConsumer) {
    return this.verifications.view(consumer);
  }

  @Post()
  @RequirePermissions('onramp:write')
  @AllowPublicKey()
  @RateLimit(VERIFICATION_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Start your identity verification',
    description:
      'Registers you, one person, with the regional payments partner on the key’s network: your country, tax id and email, and optionally your personal data and declarations. The partner runs the checks and reports each task; upload your document next. ' +
      'Only the country and the last three digits of the tax id are kept here. `409 verification_exists` once one is started, `409 identity_in_use` when the tax id or email is verified under another account, `400 identity_refused` when the partner cannot verify the person. The shared public key is refused with `403 account_required`.',
  })
  @ApiCreatedResponse({ type: VerificationEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.IdentityRefused,
      ApiErrorCode.ProviderError,
    ],
    examples: {
      [ApiErrorCode.ProviderError]: {
        message:
          'The regional payments partner refused these details: check the tax id, the email and the personal data.',
        path: PATH,
      },
    },
  })
  @Forbidden()
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.VerificationExists, ApiErrorCode.IdentityInUse],
  })
  @Unavailable()
  start(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: StartVerificationDto,
  ) {
    return this.verifications.start(consumer, dto);
  }

  @Post('documents')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('onramp:write')
  @AllowPublicKey()
  @RateLimit(DOCUMENT_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Get a link to upload your identity document',
    description:
      'A one-time link to upload one side of your identity document to: `PUT` the file to `uploadUrl` within 90 seconds. The file goes straight to the regional payments partner and never through Cosmos Pay. ' +
      'Upload both `FRONT` and `BACK` (a one-page document sends the same image twice); the `identity_document` task then moves on its own. `409 verification_required` before a verification is started. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: DocumentUploadEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.ValidationFailed, ApiErrorCode.ProviderError],
    examples: {
      [ApiErrorCode.ProviderError]: {
        message:
          'The regional payments partner refused this upload: check the file name and its extension.',
        path: `${PATH}/documents`,
      },
    },
  })
  @Forbidden()
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.VerificationRequired],
  })
  @Unavailable()
  documentUpload(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: DocumentUploadDto,
  ) {
    return this.verifications.documentUpload(consumer, dto.side, dto.fileName);
  }
}
