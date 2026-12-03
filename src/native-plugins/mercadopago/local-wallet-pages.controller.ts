import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Redirect,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { isSessionId } from '@/checkout-sessions/checkout-session';
import { Public } from '@/common/decorators/public.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { ApiError } from '@/common/errors/api-error';
import { headerValue } from '@/common/request-header';
import { LocalWalletCheckoutsService } from '@/native-plugins/mercadopago/local-wallet-checkouts.service';
import { LocalWalletConnectionsService } from '@/native-plugins/mercadopago/local-wallet-connections.service';
import {
  LOCAL_WALLET_CALLBACK_RATE_LIMIT,
  LOCAL_WALLET_NOTIFICATION_RATE_LIMIT,
  LOCAL_WALLET_REQUEST_ID_HEADER,
  LOCAL_WALLET_SIGNATURE_HEADER,
} from '@/native-plugins/mercadopago/mercadopago.constants';

/** A query value as one string, or undefined. */
const one = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= 512 ? value : undefined;

/**
 * What the local wallet partner calls, with no API key, under the keyless
 * `/v1/payment-links/` gateway route (no deploy step): the OAuth redirect of
 * a merchant connecting their account, and the notifications about a
 * session's payments. `@Public()`, budgeted per client address, kept out of
 * the published contract like every provider's webhook: integrators never
 * call them.
 *
 * The callback's `state` is the capability (random, ten minutes, used once).
 * A notification is only a reason to read the partner's own record of the
 * session's payments with the merchant's token: a forged one costs one
 * spaced read and changes nothing.
 */
@ApiExcludeController()
@Controller({ path: 'payment-links', version: '1' })
export class LocalWalletPagesController {
  constructor(
    private readonly connections: LocalWalletConnectionsService,
    private readonly checkouts: LocalWalletCheckoutsService,
  ) {}

  @Get('local-wallet/callback')
  @Public()
  @RateLimit(LOCAL_WALLET_CALLBACK_RATE_LIMIT)
  @Redirect()
  async callback(@Query() query: Record<string, unknown>) {
    return {
      url: await this.connections.callback({
        state: one(query.state),
        code: one(query.code),
        error: one(query.error),
      }),
      statusCode: HttpStatus.FOUND,
    };
  }

  @Post('checkout-sessions/:id/local-wallet/notifications')
  @Public()
  @RateLimit(LOCAL_WALLET_NOTIFICATION_RATE_LIMIT)
  @HttpCode(HttpStatus.OK)
  notify(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    // Anything but a uuid is the 404 of a missing session, before a table is read.
    if (!isSessionId(id)) throw ApiError.notFound('Checkout session not found');
    const data = (body as { data?: { id?: unknown } } | null)?.data;
    const bodyId =
      typeof data?.id === 'string' || typeof data?.id === 'number'
        ? String(data.id)
        : undefined;
    return this.checkouts.notify({
      sessionId: id,
      signature: headerValue(req, LOCAL_WALLET_SIGNATURE_HEADER),
      requestId: headerValue(req, LOCAL_WALLET_REQUEST_ID_HEADER),
      dataId: one(query['data.id']) ?? one(query.id) ?? bodyId,
    });
  }
}
