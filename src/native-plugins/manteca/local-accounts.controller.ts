import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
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
  LocalAccountParamsDto,
  OpenLocalAccountDto,
} from '@/native-plugins/manteca/dto/local-account.dto';
import {
  LocalAccountEntity,
  LocalAccountListEntity,
  LocalAccountTransferListEntity,
} from '@/native-plugins/manteca/entities/local-account.entity';
import { LocalAccountsService } from '@/native-plugins/manteca/local-accounts.service';
import { ACCOUNT_OPEN_RATE_LIMIT } from '@/native-plugins/manteca/manteca.constants';

const PATH = '/v1/local-payments/accounts';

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

/**
 * `/v1/local-payments/accounts`: bank accounts of the verified person's own
 * in local money (CVU, PIX key, CLABE, Bre-B key), opened through the
 * regional payments partner, and the money paid into them. One account per
 * currency, consumer and network. The shared public key reaches these routes
 * only to be told `403 account_required`.
 */
@ApiTags('local-payments')
@Controller({ path: 'local-payments/accounts', version: '1' })
export class LocalAccountsController {
  constructor(private readonly accounts: LocalAccountsService) {}

  @Post()
  @RequirePermissions('onramp:write')
  @AllowPublicKey()
  @RateLimit(ACCOUNT_OPEN_RATE_LIMIT)
  @ApiUpstream('Regional payments partner')
  @ApiOperation({
    summary: 'Open a local account',
    description:
      'Opens a bank account of your own in `currency`: a CVU (ARS), a PIX key (BRL), a CLABE (MXN) or a Bre-B key (COP), which anyone can pay into from a bank or a payment app. Needs an `active` verification. One account per currency: asking again answers the one you hold (a `failed` one is opened again). ' +
      'It starts `pending` while the bank registers it; its `details` appear once it is `active`. `409 local_account_exists` when you already hold one in this currency outside this account. The shared public key is refused with `403 account_required`.',
  })
  @ApiCreatedResponse({ type: LocalAccountEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.ProviderError,
      ApiErrorCode.IdentityRefused,
    ],
    examples: {
      [ApiErrorCode.ProviderError]: {
        message: 'The regional payments partner refused to open this account.',
        path: PATH,
      },
    },
  })
  @Forbidden()
  @ApiErrorResponse({
    status: 409,
    codes: [
      ApiErrorCode.VerificationRequired,
      ApiErrorCode.LocalAccountExists,
      ApiErrorCode.IdentityInUse,
    ],
  })
  @ApiErrorResponse({
    status: 503,
    codes: [ApiErrorCode.LocalPaymentsUnavailable, ApiErrorCode.Misconfigured],
    examples: {
      [ApiErrorCode.Misconfigured]: {
        message: 'Local payments are not available on this deployment.',
        path: PATH,
      },
    },
  })
  open(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: OpenLocalAccountDto,
  ) {
    return this.accounts.open(consumer, dto.currency);
  }

  @Get()
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'List your local accounts',
    description:
      'Your local accounts on the key’s network, oldest first, as last stored (read one to refresh a `pending` one). The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: LocalAccountListEntity })
  @Forbidden()
  list(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Query() query: PaginationQueryDto,
  ) {
    return this.accounts.list(consumer, { take: query.take, skip: query.skip });
  }

  @Get(':id')
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'Read one local account',
    description:
      'One of your local accounts on the key’s network, refreshed from the regional payments partner while it is `pending` (at most every 15 seconds; the last known state while the partner cannot be reached). Another account’s or network’s is a 404. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: LocalAccountEntity })
  @Forbidden()
  view(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: LocalAccountParamsDto,
  ) {
    return this.accounts.view(consumer, params.id);
  }

  @Get(':id/transfers')
  @RequirePermissions('onramp:read')
  @AllowPublicKey()
  @ApiOperation({
    summary: 'List a local account’s transfers',
    description:
      'The money paid into (and out of) one of your local accounts, newest first, as the regional payments partner reported it; a return lowers `filledAmount`, and a full one makes the transfer `cancelled`. Of the other side, only the last four characters of its account are kept. The shared public key is refused with `403 account_required`.',
  })
  @ApiOkResponse({ type: LocalAccountTransferListEntity })
  @Forbidden()
  transfers(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param() params: LocalAccountParamsDto,
    @Query() query: PaginationQueryDto,
  ) {
    return this.accounts.transfers(consumer, params.id, {
      take: query.take,
      skip: query.skip,
    });
  }
}
