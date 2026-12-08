import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { headerValue } from '@/common/request-header';
import { LocalPaymentsWebhooks } from '@/native-plugins/manteca/local-payments-webhooks.service';
import { MANTECA_SIGNATURE_HEADER } from '@/native-plugins/manteca/manteca.constants';

/**
 * Receives the regional payments partner's webhooks: in this release, its
 * users' status and onboarding changes.
 *
 * `@Public()` because the partner calls it directly, with no APISIX consumer
 * and no gateway secret: authenticity is the HMAC under the secret registered
 * with the partner (`LocalPaymentsWebhooks.receive`). Kept out of the
 * published contract, like the other providers' webhooks: integrators never
 * call it. Registered with the partner (its `PATCH /crypto/v2/company`
 * `notificationInfo`) as `<gateway>/v1/local-payments/webhooks`, with each
 * environment's own secret.
 */
@ApiExcludeController()
@Controller({ path: 'local-payments/webhooks', version: '1' })
export class LocalPaymentsWebhooksController {
  constructor(private readonly webhooks: LocalPaymentsWebhooks) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  receive(@Req() req: RawBodyRequest<Request>): Promise<{ received: true }> {
    return this.webhooks.receive({
      rawBody: req.rawBody,
      signature: headerValue(req, MANTECA_SIGNATURE_HEADER),
    });
  }
}
