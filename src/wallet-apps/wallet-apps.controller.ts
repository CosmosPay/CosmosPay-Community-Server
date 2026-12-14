import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { CurrentConsumer } from '@/common/decorators/current-consumer.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import {
  CreateWalletAppDto,
  QueryWalletAppUsersDto,
  RequestWalletAppReviewDto,
  RotateWalletAppKeyDto,
  SaveWalletAppOAuthClientDto,
  UpdateWalletAppDto,
} from '@/wallet-apps/dto/wallet-app.dto';
import {
  WalletAppDeletedEntity,
  WalletAppEntity,
  WalletAppJwksEntity,
  WalletAppKeyListEntity,
  WalletAppListEntity,
  WalletAppOAuthClientEntity,
  WalletAppUserListEntity,
} from '@/wallet-apps/entities/wallet-app.entity';
import { WalletAppsService } from '@/wallet-apps/wallet-apps.service';
import {
  WALLET_APP_JWKS_MAX_AGE_S,
  WALLET_APP_JWKS_RATE_LIMIT,
  WALLET_APP_OAUTH_METHODS,
} from '@/wallet-apps/wallet-apps.constants';

/** The `{method}` of the OAuth client routes. */
const OAuthMethodParam = () =>
  ApiParam({
    name: 'method',
    enum: WALLET_APP_OAUTH_METHODS,
    description: 'The provider whose client this is.',
  });

/**
 * The 403s of the registry routes: the gateway's, a key without the scope, and a
 * key with no organization to scope the registry by.
 */
const Forbidden = () =>
  ApiErrorResponse({
    status: 403,
    codes: [
      ApiErrorCode.InsufficientScope,
      ApiErrorCode.GatewayRequired,
      ApiErrorCode.WalletAppOrganizationRequired,
    ],
  });

/**
 * `/v1/wallet-apps`: an organization's registry of apps that sign their own users
 * in with Cosmos wallet sign-in, and each app's own key set, which its identity
 * tokens verify against.
 *
 * Never reachable with the shared public key: none of these routes carries
 * `@AllowPublicKey()`. The registry is scoped by `X-Consumer-Org`, which only the
 * gateway sets; an app's key set is `@Public()` because a developer's backend
 * fetches it with no key, as it would any issuer's.
 */
@ApiTags('wallet-apps')
@Controller({ path: 'wallet-apps', version: '1' })
export class WalletAppsController {
  constructor(private readonly apps: WalletAppsService) {}

  // Declared before the `:id` routes. Its own prefix, so the gateway can open it
  // without a key and open nothing else.
  @Get('jwks/:id')
  @Public()
  @RateLimit(WALLET_APP_JWKS_RATE_LIMIT)
  @Header('Cache-Control', `public, max-age=${WALLET_APP_JWKS_MAX_AGE_S}`)
  @ApiOperation({
    summary: 'The keys that sign one app’s identity tokens',
    description:
      'Called without an API key, by the developer’s backend, to verify the ' +
      '`identityToken` a signed-in user sends it: an EdDSA (Ed25519) JWT whose ' +
      '`aud` is the app id, `iss` is this deployment’s public base URL and `sub` ' +
      'is the user’s id in that app. Every app has keys of its own, so a token ' +
      'only verifies against its own app’s key set. Cache it, and fetch it again ' +
      'when a token names a `kid` it does not list.',
  })
  @ApiOkResponse({ type: WalletAppJwksEntity })
  @ApiErrorResponse({ status: 404, codes: [ApiErrorCode.NotFound] })
  // No signing key without the wallet keyring that seals it.
  @ApiErrorResponse({ status: 503, codes: [ApiErrorCode.Misconfigured] })
  jwks(@Param('id') id: string): Promise<WalletAppJwksEntity> {
    return this.apps.jwks(id);
  }

  @Post()
  @RequirePermissions('wallet-apps:write')
  @ApiOperation({
    summary: 'Register a wallet app',
    description:
      'Creates an app under the key’s organization and answers its public `id`, ' +
      'which the app’s pages send as `X-Cosmos-App` to the wallet sign-in routes. ' +
      '`isolated` apps get a wallet per app; `shared` apps use the person’s own ' +
      'Cosmos Pay Wallet and need Cosmos’s approval first: they are created with ' +
      'a `reviewRequest` and sign nobody in while `review.status` is `pending` or ' +
      '`rejected`. At most 20 apps per organization.',
  })
  @ApiCreatedResponse({ type: WalletAppEntity })
  @Forbidden()
  @ApiErrorResponse({ status: 409, codes: [ApiErrorCode.WalletAppLimit] })
  create(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: CreateWalletAppDto,
  ) {
    return this.apps.create(consumer, dto);
  }

  @Get()
  @RequirePermissions('wallet-apps:read')
  @ApiOperation({
    summary: 'List the organization’s wallet apps',
    description:
      'Every app of the key’s organization, newest first, disabled ones included.',
  })
  @ApiOkResponse({ type: WalletAppListEntity })
  @Forbidden()
  findAll(@CurrentConsumer() consumer: GatewayConsumer) {
    return this.apps.findAll(consumer);
  }

  @Get(':id')
  @RequirePermissions('wallet-apps:read')
  @ApiOperation({
    summary: 'Get a wallet app',
    description:
      'One of the organization’s apps, with how many users ever signed in and ' +
      'how many did in the last 30 days. Another organization’s app answers 404.',
  })
  @ApiOkResponse({ type: WalletAppEntity })
  @Forbidden()
  findOne(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
  ) {
    return this.apps.findOne(consumer, id);
  }

  @Patch(':id')
  @RequirePermissions('wallet-apps:write')
  @ApiOperation({
    summary: 'Change a wallet app',
    description:
      'Name, logo, origins, return URLs, methods, or `status`: `disabled` stops ' +
      'every sign-in and token renewal for the app and keeps its users and their ' +
      'backups, so enabling it again brings everything back. `mode` is fixed at ' +
      'creation. Changing an approved shared app’s name, logo or origins sends ' +
      'it back to Cosmos’s review.',
  })
  @ApiOkResponse({ type: WalletAppEntity })
  @Forbidden()
  update(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
    @Body() dto: UpdateWalletAppDto,
  ) {
    return this.apps.update(consumer, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('wallet-apps:write')
  @ApiOperation({
    summary: 'Delete a wallet app',
    description:
      'Deletes the app for good. Its sign-in stops at once and its id is never ' +
      'issued again. In an `isolated` app every user account goes with it, with ' +
      'the cloud backups of their wallets: the wallets stay on the users’ ' +
      'devices, but nobody can restore one from a backup any more. In a `shared` ' +
      'app only the users’ link to the app goes; their Cosmos Pay Wallets stay. ' +
      'To keep everything, set `status: disabled` with `PATCH` instead.',
  })
  @ApiOkResponse({ type: WalletAppDeletedEntity })
  @Forbidden()
  remove(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
  ) {
    return this.apps.remove(consumer, id);
  }

  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('wallet-apps:write')
  @ApiOperation({
    summary: 'Ask Cosmos to review a shared app again',
    description:
      'For a shared app that was rejected, or that is waiting and needs a better ' +
      'reason. Its review goes back to `pending`, and Cosmos’s previous note is ' +
      'cleared.',
  })
  @ApiOkResponse({ type: WalletAppEntity })
  @Forbidden()
  requestReview(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
    @Body() dto: RequestWalletAppReviewDto,
  ) {
    return this.apps.requestReview(consumer, id, dto);
  }

  @Get(':id/keys')
  @RequirePermissions('wallet-apps:read')
  @ApiOperation({
    summary: 'List an app’s signing keys',
    description:
      'The key that signs the app’s identity tokens now, and the ones a rotation ' +
      'retired that are still published. Public keys only appear in the key set.',
  })
  @ApiOkResponse({ type: WalletAppKeyListEntity })
  @Forbidden()
  listKeys(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
  ) {
    return this.apps.listKeys(consumer, id);
  }

  @Post(':id/keys/rotate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('wallet-apps:write')
  @ApiOperation({
    summary: 'Rotate an app’s signing key',
    description:
      'Makes a new key that signs every identity token from now on. The previous ' +
      'key stays in the app’s key set until the tokens it signed expire (about ' +
      'an hour), unless `revokePrevious` drops it at once. Only this app’s ' +
      'tokens are affected.',
  })
  @ApiOkResponse({ type: WalletAppKeyListEntity })
  @Forbidden()
  rotateKey(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
    @Body() dto: RotateWalletAppKeyDto,
  ) {
    return this.apps.rotateKey(consumer, id, dto);
  }

  @Put(':id/oauth/:method')
  @RequirePermissions('wallet-apps:write')
  @OAuthMethodParam()
  @ApiOperation({
    summary: 'Save an app’s own OAuth client',
    description:
      'Optional: without a client of its own, an app signs its users in to ' +
      'Google and GitHub through Cosmos Pay’s own sign-in. A saved client, ' +
      'created in the provider’s console with `redirectUri` (from the app’s ' +
      'read) as its redirect URI, replaces it for that method, so the ' +
      'provider’s screen shows the app’s name. The secret is handed to the ' +
      'sign-in provider and never stored here or answered back; send both ' +
      'again to change them.',
  })
  @ApiOkResponse({ type: WalletAppOAuthClientEntity })
  @Forbidden()
  @ApiErrorResponse({ status: 502, codes: [ApiErrorCode.ProviderUnavailable] })
  @ApiErrorResponse({ status: 503, codes: [ApiErrorCode.Misconfigured] })
  saveOAuthClient(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
    @Param('method') method: string,
    @Body() dto: SaveWalletAppOAuthClientDto,
  ) {
    return this.apps.saveOAuthClient(consumer, id, method, dto);
  }

  @Delete(':id/oauth/:method')
  @RequirePermissions('wallet-apps:write')
  @OAuthMethodParam()
  @ApiOperation({
    summary: 'Remove an app’s own OAuth client',
    description:
      'The provider stops being offered to the app’s users until a client is ' +
      'saved again. Its users keep their accounts.',
  })
  @ApiOkResponse({ type: WalletAppOAuthClientEntity })
  @Forbidden()
  @ApiErrorResponse({ status: 502, codes: [ApiErrorCode.ProviderUnavailable] })
  removeOAuthClient(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
    @Param('method') method: string,
  ) {
    return this.apps.removeOAuthClient(consumer, id, method);
  }

  @Get(':id/users')
  @RequirePermissions('wallet-apps:read')
  @ApiOperation({
    summary: 'List the people who signed in to a wallet app',
    description:
      'Most recently seen first, as `{ data, total, take, skip }` with `take` up ' +
      'to 100. Each user’s `id` is the `sub` of their identity tokens in this ' +
      'app, with their email, name, sign-in method and wallet addresses.',
  })
  @ApiOkResponse({ type: WalletAppUserListEntity })
  @Forbidden()
  listUsers(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('id') id: string,
    @Query() query: QueryWalletAppUsersDto,
  ) {
    return this.apps.listUsers(consumer, id, query);
  }
}
