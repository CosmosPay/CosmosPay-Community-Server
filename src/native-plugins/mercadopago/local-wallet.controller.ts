import { Body, Controller, Delete, Get, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { CurrentConsumer } from '@/common/decorators/current-consumer.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { ConnectLocalWalletDto } from '@/native-plugins/mercadopago/dto/local-wallet.dto';
import {
  LocalWalletAuthorizationEntity,
  LocalWalletConnectionEntity,
} from '@/native-plugins/mercadopago/entities/local-wallet.entity';
import { LocalWalletConnectionsService } from '@/native-plugins/mercadopago/local-wallet-connections.service';

/**
 * `/v1/checkout/local-wallet`: the merchant's own account at the local wallet
 * partner, where the `local_wallet` method of their checkout sessions is
 * paid. Thin: validation, scopes, one service call each.
 */
const PATH = '/v1/checkout/local-wallet';

/** The plugin is enabled without its application's settings. */
const UNCONFIGURED = ApiErrorResponse({
  status: 503,
  codes: [ApiErrorCode.Misconfigured],
  description:
    'This deployment does not serve local wallet accounts (the application is not configured).',
  examples: {
    [ApiErrorCode.Misconfigured]: {
      message: 'This deployment does not serve local wallet accounts.',
      path: PATH,
    },
  },
});

@ApiTags('checkout-local-wallet')
@Controller({ path: 'checkout/local-wallet', version: '1' })
export class LocalWalletController {
  constructor(private readonly connections: LocalWalletConnectionsService) {}

  @Post('connect')
  @RequirePermissions('payments:write')
  @ApiOperation({
    summary: 'Start connecting your local wallet account',
    description:
      'Answers the local wallet partner’s authorization page for your account, valid ten minutes: open it in your browser, authorize, and you come back to `returnUrl` told how it went. ' +
      'Once connected, your checkout sessions priced in your account’s currency (`localAmount`, `localCurrency`) also offer `local_wallet`, paid into that account. One account per network: connecting again replaces it. The test network connects the partner’s test accounts only.',
  })
  @ApiCreatedResponse({ type: LocalWalletAuthorizationEntity })
  @UNCONFIGURED
  connect(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: ConnectLocalWalletDto,
  ) {
    return this.connections.connect(consumer, dto.returnUrl);
  }

  @Get()
  @RequirePermissions('payments:read')
  @ApiOperation({
    summary: 'Read your local wallet account connection',
    description:
      'Whether a local wallet account is connected on this key’s network, its id and the currency your sessions must be priced in to offer it. Never a token.',
  })
  @ApiOkResponse({ type: LocalWalletConnectionEntity })
  @UNCONFIGURED
  status(@CurrentConsumer() consumer: GatewayConsumer) {
    return this.connections.status(consumer);
  }

  @Delete()
  @RequirePermissions('payments:write')
  @ApiOperation({
    summary: 'Disconnect your local wallet account',
    description:
      'Forgets your local wallet account on this key’s network: its checkouts still open are ended first, and new sessions stop offering `local_wallet`. A payment that still lands on an ended checkout is not read any more: the money stays in your account there. Answers the connection as it now stands.',
  })
  @ApiOkResponse({ type: LocalWalletConnectionEntity })
  @UNCONFIGURED
  disconnect(@CurrentConsumer() consumer: GatewayConsumer) {
    return this.connections.disconnect(consumer);
  }
}
