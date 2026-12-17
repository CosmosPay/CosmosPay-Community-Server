import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
  applyDecorators,
} from '@nestjs/common';
import { Response } from 'express';
import {
  ApiExtraModels,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { AllowPublicKey } from '@/common/decorators/allow-public-key.decorator';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { ApiUpstream } from '@/common/decorators/api-upstream.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import {
  WALLET_ADDRESSES_RATE_LIMIT,
  WALLET_AUTH_AUTHORIZE_RATE_LIMIT,
  WALLET_AUTH_CLAIM_RATE_LIMIT,
  WALLET_AUTH_EMAIL_RATE_LIMIT,
  WALLET_AUTH_FINISH_RATE_LIMIT,
  WALLET_AUTH_POLL_RATE_LIMIT,
  WALLET_RECOVERY_SETUP_GLOBAL_RATE_LIMIT,
  WALLET_APP_HEADER,
  WALLET_RECOVERY_SETUP_RATE_LIMIT,
  WALLET_SESSION_HEADER,
} from '@/wallet-auth/wallet-auth.constants';
import { WALLET_APP_TOKEN_RATE_LIMIT } from '@/wallet-apps/wallet-apps.constants';
import { WalletAuthService } from '@/wallet-auth/wallet-auth.service';
import {
  CALLBACK_PAGE_CSP,
  callbackPage,
} from '@/wallet-auth/wallet-auth-page';
import {
  ClaimWalletOauthDto,
  FinishWalletSignInDto,
  RenewWalletAppTokenDto,
  ReplaceWalletAddressesDto,
  ReplaceWalletBackupDto,
  SponsorRecoverySetupDto,
  StartWalletEmailDto,
  StartWalletOauthDto,
  VerifyWalletEmailDto,
} from '@/wallet-auth/dto/wallet-auth.dto';
import {
  WalletAddressesStoredEntity,
  WalletAppSignInFinishedEntity,
  WalletAppTokenEntity,
  WalletAuthProvidersEntity,
  WalletAuthReadyEntity,
  WalletAuthSignInAppEntity,
  WalletAuthStatusEntity,
  WalletAuthVerifyEmailEntity,
  WalletBackupUpdatedEntity,
  WalletCodeInvalidEntity,
  WalletEmailStartedEntity,
  WalletOauthStartedEntity,
  WalletRecoverySetupEntity,
  WalletSignInFinishedEntity,
} from '@/wallet-auth/entities/wallet-auth.entity';

/**
 * A response discriminated on `status`, published as every branch rather than
 * as one shape with optional fields — which branch came back IS the information.
 */
const oneOf = (...models: Parameters<typeof getSchemaPath>[0][]) => ({
  schema: { oneOf: models.map((m) => ({ $ref: getSchemaPath(m) })) },
});

/**
 * A route a wallet app's page calls with `X-Cosmos-App`. Documents the header and
 * the 403 of a page that is not one of the app's origins, listed with the shared
 * 403 codes because a route's own 403 replaces the shared one in the spec. The
 * app's 400 goes in each route's own 400 list, for the same reason.
 */
const WalletAppAware = () =>
  applyDecorators(
    ApiHeader({
      name: 'X-Cosmos-App',
      required: false,
      description:
        'A wallet app’s id, sent from the app’s own pages: the sign-in then runs in ' +
        'that app, with its own accounts and backups, and only from one of its ' +
        '`allowedOrigins` (the browser’s `Origin`). Omit it for the Cosmos Pay Wallet.',
    }),
    ApiErrorResponse({
      status: 403,
      codes: [
        ApiErrorCode.WalletAppOriginNotAllowed,
        ApiErrorCode.InsufficientScope,
        ApiErrorCode.GatewayRequired,
      ],
    }),
  );

/** The app a request names, as the service resolves it. */
const appRequest = (appId: string | undefined, origin: string | undefined) => ({
  appId,
  origin,
});

/**
 * The wallet's own sign-in.
 *
 * Two kinds of caller reach this controller, and the split decides every
 * decorator here:
 *
 *  * **The wallet**, which holds the SHARED public key like any anonymous
 *    wallet. Those routes carry `@AllowPublicKey()`, and that is not a
 *    weakening: signing in is what a wallet does BEFORE it has an account, so a
 *    route requiring an account key would be a door that only opens from the
 *    inside. Every response here is a pure function of what the caller already
 *    proved — a handshake it opened, a code sent to a mailbox, a signature by a
 *    key it holds — and never a per-consumer row.
 *  * **A browser**, exactly once, at the OAuth callback. That route is
 *    `@Public()` by necessity: a navigation carries no API key and no gateway
 *    consumer. The unguessable `state` is all it carries, and all a `state` buys
 *    is a state transition — the identity behind it is collected by the device
 *    that holds the PKCE verifier, which the browser never had.
 *
 * Nothing here is reachable with an ordinary account key in a way that matters:
 * the credential on every route is the handshake, the code or the signature, not
 * the API key.
 */
@ApiTags('wallet-auth')
@ApiExtraModels(
  WalletAuthReadyEntity,
  WalletAuthVerifyEmailEntity,
  WalletCodeInvalidEntity,
  WalletSignInFinishedEntity,
  WalletAppSignInFinishedEntity,
)
@Controller({ path: 'wallet/auth', version: '1' })
export class WalletAuthController {
  constructor(private readonly walletAuth: WalletAuthService) {}

  @Get('providers')
  @AllowPublicKey()
  @RequirePermissions('payments:read')
  @ApiOperation({
    summary: 'Which sign-in doors this deployment has',
    description:
      'Render buttons from this rather than from a compiled-in list. A ' +
      'deployment with no Google credentials should not show a Google button ' +
      'that dies at the consent screen. With `X-Cosmos-App`, only the methods ' +
      'the app enabled: `providers` lists the direct ones, and each of `sources` ' +
      'starts with `provider: authentik` and that `source`.',
  })
  @ApiOkResponse({ type: WalletAuthProvidersEntity })
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.WalletAppUnavailable],
  })
  providers(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
  ): Promise<WalletAuthProvidersEntity> {
    return this.walletAuth.providers(appRequest(appId, origin));
  }

  /* --------------------------------- OAuth -------------------------------- */

  @Post('oauth/authorize')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  // Every call writes a handshake row that outlives its TTL by the sweep grace.
  @RateLimit(WALLET_AUTH_AUTHORIZE_RATE_LIMIT)
  @ApiOperation({
    summary: 'Open a provider sign-in',
    description:
      'Returns the URL to open in a browser. Keep the PKCE verifier on the ' +
      'device: the `state` travels through the browser and buys only polling, ' +
      'while the verifier is what redeems the handshake. In a wallet app, ' +
      '`returnTo` must be one of the app’s return URLs.',
  })
  @ApiOkResponse({ type: WalletOauthStartedEntity })
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletProviderUnavailable,
      ApiErrorCode.WalletReturnUrlNotAllowed,
      ApiErrorCode.WalletAppUnavailable,
    ],
  })
  @ApiErrorResponse({
    status: 503,
    codes: [ApiErrorCode.WalletProviderUnavailable],
  })
  startOauth(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: StartWalletOauthDto,
  ) {
    return this.walletAuth.startOauth(dto, appRequest(appId, origin));
  }

  /**
   * Where Authentik, Google or GitHub returns the browser.
   *
   * Documented rather than hidden: this URL is something the operator registers
   * with each provider, so leaving it out of the contract hides the one part of
   * the setup that has to be exactly right. It is never called by a client's
   * code.
   */
  @Get('oauth/callback/:provider')
  @Public()
  @ApiOperation({
    summary: 'Where the provider returns the browser after consent',
    description:
      'Not called by your code: the person’s browser lands here. Public by ' +
      'necessity: a navigation carries no API key and no gateway consumer. It ' +
      'renders a page (or, when the handshake was opened with a `returnTo`, ' +
      'redirects to it with the `state`) and nothing else; the identity is ' +
      'collected by the device that holds the PKCE verifier. Register ' +
      '`{WALLET_AUTH_PUBLIC_BASE_URL}/v1/wallet/auth/oauth/callback/{provider}` ' +
      'with each provider.',
  })
  @ApiParam({ name: 'provider', enum: ['authentik', 'google', 'github'] })
  @ApiQuery({
    name: 'code',
    required: false,
    description:
      'The authorization code the provider issued, which this service ' +
      "exchanges with the provider for the person's identity. Missing, a " +
      'pending handshake ends `denied`.',
  })
  @ApiQuery({
    name: 'state',
    required: false,
    description:
      "The handshake's `state`, as `POST /v1/wallet/auth/oauth/authorize` " +
      'answered it. Missing, unknown, for another provider, no longer pending ' +
      'or past its expiry: the callback reports `expired` and changes nothing.',
  })
  @ApiQuery({
    name: 'error',
    required: false,
    description:
      'Sent by the provider when the person declined or the authorization ' +
      'failed. Any value ends a pending handshake `denied`, and no code is ' +
      'exchanged.',
  })
  @ApiResponse({
    status: 200,
    description:
      'A "you can go back to your wallet" page. It never contains the identity ' +
      'or a token.',
    content: { 'text/html': { schema: { type: 'string' } } },
  })
  @ApiResponse({
    status: 302,
    description:
      'The handshake was opened with a `returnTo`: the browser is sent there ' +
      'with `?state=…`, plus `&error=<reason>` when the sign-in did not ' +
      'succeed. The same reason tokens the poll reports; never the identity.',
    headers: {
      Location: {
        description: 'The wallet return URL with `state` (and `error`).',
        schema: { type: 'string' },
      },
    },
  })
  async callback(
    @Param('provider') provider: string,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const outcome = await this.walletAuth.handleCallback(provider, {
      code,
      state,
      error,
    });
    // A native wallet's auth session closes only when the browser reaches the
    // wallet's own URL, so a handshake opened with one is sent back there.
    if (outcome.redirectTo) {
      res.redirect(302, outcome.redirectTo);
      return;
    }
    // Otherwise always 200 with a page. A status code is for the client that
    // made the request, and the client here is a person looking at a browser.
    // Its own CSP, replacing helmet's: the page's one script closes the window.
    res
      .status(200)
      .setHeader('Content-Security-Policy', CALLBACK_PAGE_CSP)
      .type('text/html')
      .send(callbackPage(outcome));
  }

  @Get('oauth/session/:state')
  @AllowPublicKey()
  @RequirePermissions('payments:read')
  // Sized for a wallet polling every couple of seconds while someone reads a
  // consent screen — that is the correct use of this route, not abuse of it.
  @RateLimit(WALLET_AUTH_POLL_RATE_LIMIT)
  @ApiOperation({
    summary: 'Poll a sign-in',
    description:
      'Answers on the `state` alone, and never returns the identity at any ' +
      'status. Poll until it leaves `pending`, then redeem with the verifier.',
  })
  @ApiOkResponse({ type: WalletAuthStatusEntity })
  pollStatus(@Param('state') state: string) {
    return this.walletAuth.pollStatus(state);
  }

  @Get('oauth/session/:state/app')
  @AllowPublicKey()
  @RequirePermissions('payments:read')
  // The provider's page asks once per page; it shares the poll's budget.
  @RateLimit(WALLET_AUTH_POLL_RATE_LIMIT)
  @ApiOperation({
    summary: 'The app a sign-in is for',
    description:
      'For the provider’s pages (the Authentik flow the browser opens): the wallet ' +
      'app the `state` in their URL belongs to, so they can show its name and logo ' +
      'beside Cosmos’s. Answers on the `state` alone, like the poll, and only with ' +
      'what is public anyway: the logo only when its domain proved the app ' +
      '(`/.well-known/cosmos-pay.json`), as the code email does. `app` is null ' +
      'for the Cosmos Pay Wallet’s own sign-ins and once the handshake is no ' +
      'longer pending.',
  })
  @ApiOkResponse({ type: WalletAuthSignInAppEntity })
  signInApp(@Param('state') state: string) {
    return this.walletAuth.signInApp(state);
  }

  @Post('oauth/claim')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  @RateLimit(WALLET_AUTH_CLAIM_RATE_LIMIT)
  @ApiOperation({
    summary: 'Redeem a handshake with the PKCE verifier',
    description:
      'A NEW email ends here, with a session token. An email that ALREADY has ' +
      'an account gets `verify_email` instead and a code in its inbox: a ' +
      'provider proves who consented, not who opened the sign-in, and an ' +
      'existing account is where the backup worth stealing is. An Authentik ' +
      'email the provider has not confirmed also gets `verify_email`, account ' +
      'or not, under the same per-address cooldown as `email/start`. The ' +
      'exception is a sign-in through Authentik’s emailed link (the `email` ' +
      'source), whose ID token carries `cosmos_inbox_proven: true`: that login ' +
      'already proved the inbox, so an existing account ends here too, with its ' +
      'backups and the `idToken`.',
  })
  @ApiOkResponse(oneOf(WalletAuthReadyEntity, WalletAuthVerifyEmailEntity))
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletVerifierInvalid,
      ApiErrorCode.WalletLoginCodeCooldown,
      ApiErrorCode.WalletAppUnavailable,
    ],
  })
  claimOauth(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: ClaimWalletOauthDto,
  ) {
    return this.walletAuth.claimOauth(dto, appRequest(appId, origin));
  }

  /* --------------------------------- email -------------------------------- */

  @Post('email/start')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  // The tight one: the only route here that makes this service send mail to an
  // address the caller chose. A per-row cooldown backs it up, because the
  // budget's subject is a client address and the mailbox is somebody else's.
  @RateLimit(WALLET_AUTH_EMAIL_RATE_LIMIT)
  @ApiOperation({
    summary: 'Send a sign-in code to a mailbox',
    description:
      'Emails a six-digit code to `email`, valid 15 minutes ' +
      '(`expiresInSeconds`), and answers a `claimToken` naming that code; send ' +
      'both to `POST /v1/wallet/auth/email/verify`. One mailbox gets at most one ' +
      'code a minute and 10 in 24 hours, whoever asks: more is ' +
      '`400 wallet_login_code_cooldown`. Only SHA-256 hashes of the code and ' +
      'the claim token are stored.',
  })
  @ApiOkResponse({ type: WalletEmailStartedEntity })
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletLoginCodeCooldown,
      ApiErrorCode.WalletAppUnavailable,
      ApiErrorCode.WalletProviderUnavailable,
    ],
  })
  startEmail(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: StartWalletEmailDto,
  ) {
    return this.walletAuth.startEmail(dto, appRequest(appId, origin));
  }

  @Post('email/verify')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  @RateLimit(WALLET_AUTH_CLAIM_RATE_LIMIT)
  @ApiOperation({
    summary: 'Answer a sign-in code',
    description:
      'Wrong codes are counted on the row, not by the client. Five burns it, ' +
      'and a burned code is replaced by asking for another.',
  })
  @ApiOkResponse(oneOf(WalletAuthReadyEntity, WalletCodeInvalidEntity))
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.WalletAppUnavailable],
  })
  verifyEmail(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: VerifyWalletEmailDto,
  ) {
    return this.walletAuth.verifyEmail(dto, appRequest(appId, origin));
  }

  /* --------------------------------- finish ------------------------------- */

  @Post('finish')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  // Verifies an ed25519 signature before it writes, which is real CPU on a route
  // the shared key can reach.
  @RateLimit(WALLET_AUTH_FINISH_RATE_LIMIT)
  // A Stellar signature not by the master key is weighed against the account's
  // current signers, read from Horizon (`signedForAccount`).
  @ApiUpstream('Horizon')
  @ApiOperation({
    summary: 'Attach the proven identity to the account this device signs for',
    description:
      'Send the session token as `X-Wallet-Session: {sessionToken}`. The ' +
      'gateway strips `Authorization`. The signature covers ' +
      'exactly:\n\n' +
      '```\n' +
      'Cosmos Pay Wallet sign-in\n' +
      'email: {lowercased email}\n' +
      'account: {address}\n' +
      'at: {signedAt}\n' +
      '```\n\n' +
      'signed over those raw UTF-8 bytes with the account key, base64. The ' +
      'first line is one no Stellar transaction envelope can begin with, which ' +
      'is what makes signing it safe.\n\n' +
      'On Solana, Monad and Arc (`chain`), a `chain: {chain}` line follows the ' +
      'first one. Solana signs the bytes with ed25519 (`signMessage`; base64 ' +
      'or base58); Monad and Arc with EIP-191 `personal_sign` (0x-hex).\n\n' +
      'In a wallet app (`X-Cosmos-App`), an `app: {appId}` line comes right ' +
      'after the first one (before `chain:`), the session must come from a ' +
      'sign-in in that app, and the answer is the user’s id in the app and an ' +
      'identity token for its backend instead of gateway keys.',
  })
  @ApiHeader({
    name: 'X-Wallet-Session',
    description:
      '{sessionToken}, from the sign-in that just finished. ' +
      '`Authorization: Bearer {sessionToken}` is read too, but only on a ' +
      'direct call: APISIX strips it.',
    required: true,
  })
  @ApiOkResponse(
    oneOf(WalletSignInFinishedEntity, WalletAppSignInFinishedEntity),
  )
  @WalletAppAware()
  @ApiErrorResponse({
    status: 401,
    codes: [ApiErrorCode.WalletSessionInvalid],
  })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletSignatureInvalid,
      ApiErrorCode.WalletBackupInvalid,
      ApiErrorCode.WalletBackupLimit,
      ApiErrorCode.WalletAppUnavailable,
    ],
  })
  finish(
    @Headers(WALLET_SESSION_HEADER) session: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: FinishWalletSignInDto,
  ) {
    return this.walletAuth.finish(
      sessionToken(session, authorization),
      dto,
      appRequest(appId, origin),
    );
  }

  @Post('token')
  @HttpCode(200)
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  @RateLimit(WALLET_APP_TOKEN_RATE_LIMIT)
  // A recovered Stellar account signs with a key Horizon lists, as on `finish`.
  @ApiUpstream('Horizon')
  @ApiOperation({
    summary: 'Renew a wallet app user’s identity token',
    description:
      'Needs `X-Cosmos-App`. No session and no email: the wallet the account is ' +
      'attached to signs exactly:\n\n' +
      '```\n' +
      'Cosmos Pay Wallet session\n' +
      'app: {appId}\n' +
      'account: {address}\n' +
      'at: {signedAt}\n' +
      '```\n\n' +
      'with a `chain: {chain}` line after `app:` on Solana, Monad and Arc, signed ' +
      'as for sign-in. Answers a new identity token; an address with no account in ' +
      'the app is `404 wallet_account_mismatch`.',
  })
  @ApiOkResponse({ type: WalletAppTokenEntity })
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletSignatureInvalid,
      ApiErrorCode.WalletAppUnavailable,
    ],
  })
  @ApiErrorResponse({
    status: 404,
    codes: [ApiErrorCode.WalletAccountMismatch],
  })
  renewAppToken(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: RenewWalletAppTokenDto,
  ) {
    return this.walletAuth.renewAppToken(dto, appRequest(appId, origin));
  }
}

/**
 * `PUT /v1/wallet/backup` — its own controller because it is its own resource,
 * and because it takes no sign-in at all: the signature by the box's own address
 * is the credential.
 */
@ApiTags('wallet-auth')
@Controller({ path: 'wallet', version: '1' })
export class WalletBackupController {
  constructor(private readonly walletAuth: WalletAuthService) {}

  @Put('backup')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  @RateLimit(WALLET_AUTH_FINISH_RATE_LIMIT)
  // Same signer lookup as `finish`: a recovered account signs with a key Horizon lists.
  @ApiUpstream('Horizon')
  @ApiOperation({
    summary: 'Replace the sealed box stored for an account',
    description:
      'What `changePassword` on the device sends. No session: the signature is ' +
      'the credential, and it covers the SHA-256 of the box, so one signature ' +
      'stores exactly one box and cannot be replayed to store another. The ' +
      'bytes are:\n\n' +
      '```\n' +
      'Cosmos Pay Wallet backup\n' +
      'account: {address}\n' +
      'box: {sha256 hex of box}\n' +
      'at: {signedAt}\n' +
      '```\n\n' +
      'On Solana, Monad and Arc a `chain: {chain}` line follows the first one, and ' +
      'the bytes are signed as for sign-in. In a wallet app (`X-Cosmos-App`) an ' +
      '`app: {appId}` line comes right after the first one, and only that app’s ' +
      'box for the address is replaced.',
  })
  @ApiOkResponse({ type: WalletBackupUpdatedEntity })
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletSignatureInvalid,
      ApiErrorCode.WalletBackupInvalid,
      ApiErrorCode.WalletAppUnavailable,
    ],
  })
  @ApiErrorResponse({
    status: 404,
    codes: [ApiErrorCode.WalletAccountMismatch],
  })
  replaceBackup(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: ReplaceWalletBackupDto,
  ) {
    return this.walletAuth.replaceBackupBox(dto, appRequest(appId, origin));
  }

  @Put('addresses')
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  // One signature check per listed chain plus the account's, on a route the
  // shared key reaches.
  @RateLimit(WALLET_ADDRESSES_RATE_LIMIT)
  // Same signer lookup as the backup: a recovered account signs with a key Horizon lists.
  @ApiUpstream('Horizon')
  @ApiOperation({
    summary: 'Record the wallet’s address on every chain',
    description:
      'Stores the address the wallet derives on each chain from its seed, beside ' +
      'the account. No session: the account and every listed address sign the ' +
      'SAME bytes, each with its own key:\n\n' +
      '```\n' +
      'Cosmos Pay Wallet addresses\n' +
      'account: {account}\n' +
      'addresses: {sha256 hex of the list}\n' +
      'at: {signedAt}\n' +
      '```\n\n' +
      'The list is each entry as `{chain}:{address}` (EIP-55 on Monad and Arc), ' +
      'sorted, joined by `\\n`; on a Solana, Monad or Arc account a ' +
      '`chain: {chain}` line follows the first one, and in a wallet app ' +
      '(`X-Cosmos-App`) an `app: {appId}` line comes right after it, before ' +
      '`chain:`. One signature that does not verify refuses the whole list; each ' +
      'listed chain is upserted, and a chain left out keeps its address.',
  })
  @ApiOkResponse({ type: WalletAddressesStoredEntity })
  @WalletAppAware()
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.WalletSignatureInvalid,
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.WalletAppUnavailable,
    ],
    examples: {
      [ApiErrorCode.WalletSignatureInvalid]: {
        message:
          'The signature of the solana address does not verify against it.',
        path: '/v1/wallet/addresses',
      },
      [ApiErrorCode.ValidationFailed]: {
        message: ['addresses must list each chain once'],
        path: '/v1/wallet/addresses',
      },
    },
  })
  @ApiErrorResponse({
    status: 404,
    codes: [ApiErrorCode.WalletAccountMismatch],
    description:
      '`wallet_account_mismatch`: No account of this realm signs in with the wallet that signed',
    examples: {
      [ApiErrorCode.WalletAccountMismatch]: {
        summary:
          'No account of this realm signs in with the wallet that signed',
        message: 'No account is attached to that wallet.',
        path: '/v1/wallet/addresses',
      },
    },
  })
  replaceAddresses(
    @Headers(WALLET_APP_HEADER) appId: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() dto: ReplaceWalletAddressesDto,
  ) {
    return this.walletAuth.replaceAddresses(dto, appRequest(appId, origin));
  }

  /**
   * `POST /v1/wallet/recovery/setup` — the operator pays the reserve of an
   * account's two SEP-30 signers and hands back the transaction that adds them.
   *
   * Here, on the main deployment, and never on a recovery server: the sponsor
   * key is the operator's money, and the recovery servers are the two hosts that
   * must not also be able to spend it.
   */
  @Post('recovery/setup')
  @HttpCode(200)
  @AllowPublicKey()
  @RequirePermissions('payments:write')
  @RateLimit(
    WALLET_RECOVERY_SETUP_RATE_LIMIT,
    WALLET_RECOVERY_SETUP_GLOBAL_RATE_LIMIT,
  )
  // Reads the account's sequence and signers from Horizon on every call.
  @ApiUpstream('Horizon')
  @ApiOperation({
    summary: "Sponsor the reserve of an account's two recovery signers",
    description:
      'Send the session token as `X-Wallet-Session: {sessionToken}`. The ' +
      'gateway strips `Authorization`. The signature covers ' +
      'exactly:\n\n' +
      '```\n' +
      'Cosmos Pay Wallet recovery setup\n' +
      'account: {stellarAddress}\n' +
      'signers: {signerA},{signerB}\n' +
      'at: {signedAt}\n' +
      '```\n\n' +
      'The envelope comes back signed by the sponsor only. Once per account: ' +
      'refused when the account already has a signer besides its master key, ' +
      'and for a session from a wallet app.',
  })
  @ApiHeader({
    name: 'X-Wallet-Session',
    description:
      '{sessionToken}. `Authorization: Bearer {sessionToken}` is read too, ' +
      'but only on a direct call: APISIX strips it.',
    required: true,
  })
  @ApiOkResponse({ type: WalletRecoverySetupEntity })
  @ApiErrorResponse({ status: 401, codes: [ApiErrorCode.WalletSessionInvalid] })
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.WalletSignatureInvalid],
  })
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.WalletRecoverySetupRefused],
  })
  sponsorRecoverySetup(
    @Headers(WALLET_SESSION_HEADER) session: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() dto: SponsorRecoverySetupDto,
  ) {
    return this.walletAuth.sponsorRecoverySetup(
      sessionToken(session, authorization),
      dto,
    );
  }
}

/**
 * The session token, or a refusal.
 *
 * `X-Wallet-Session` first: through APISIX it is the only place the token can
 * ride, because the gateway strips `Authorization` (see WALLET_SESSION_HEADER).
 * A `Bearer` in `Authorization` is the fallback for a direct call.
 *
 * Refusing an absent token here rather than letting an empty string reach
 * `readSessionToken` keeps the two failures apart: "you sent no token" and "the
 * token you sent is not good" are different sentences, and the second one sends
 * whoever is debugging to look at their sealing secret.
 */
function sessionToken(
  session: string | undefined,
  authorization: string | undefined,
): string {
  const direct = session?.trim();
  if (direct) return direct;
  const match = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? '');
  if (!match) {
    throw ApiError.unauthorized(
      ApiErrorCode.WalletSessionInvalid,
      'Send the session token as `X-Wallet-Session: {token}`.',
    );
  }
  return match[1].trim();
}
