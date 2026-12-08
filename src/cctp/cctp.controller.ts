import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CctpService } from '@/cctp/cctp.service';
import {
  CCTP_CREATE_RATE_LIMIT,
  CCTP_QUOTE_RATE_LIMIT,
  CCTP_STATUS_RATE_LIMIT,
  CCTP_SUBMIT_RATE_LIMIT,
} from '@/cctp/cctp.constants';
import { CreateCctpTransferDto } from '@/cctp/dto/create-cctp-transfer.dto';
import { QuoteCctpDto } from '@/cctp/dto/quote-cctp.dto';
import { SubmitCctpTransferDto } from '@/cctp/dto/submit-cctp-transfer.dto';
import {
  CctpQuoteEntity,
  CctpRoutesEntity,
  CctpSubmitResultEntity,
  CctpTransferEntity,
  CctpTransferStatusEntity,
} from '@/cctp/entities/cctp.entity';
import { AllowPublicKey } from '@/common/decorators/allow-public-key.decorator';
import { ApiErrorResponse } from '@/common/decorators/api-error-response.decorator';
import { ApiUpstream } from '@/common/decorators/api-upstream.decorator';
import { CurrentConsumer } from '@/common/decorators/current-consumer.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';

const EXAMPLE_SOURCE =
  'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';

/**
 * The messages these routes really send, for the published examples: the
 * shared table's come from other routes, and an example that cannot occur
 * here is worse than none.
 */
const CCTP_MESSAGES: Partial<Record<ApiErrorCode, string>> = {
  [ApiErrorCode.NetworkUnsupported]:
    'The USDC bridge leaves from Stellar mainnet only. Use a prod API key.',
  [ApiErrorCode.InvalidAmount]:
    'amount does not cover the bridge fee to Ethereum (0.684951 USDC). Send more.',
  [ApiErrorCode.ValidationFailed]:
    'recipient has an invalid EIP-55 checksum: check the address, or send it in lowercase',
  [ApiErrorCode.TrustlineMissing]:
    `Account ${EXAMPLE_SOURCE} has no trustline for ` +
    'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN, so it ' +
    'holds no USDC to send. Add the trustline and receive USDC first, then ' +
    'try again.',
  [ApiErrorCode.InsufficientBalance]: `Account ${EXAMPLE_SOURCE} can send 12.5 USDC, but this transfer takes 25.`,
  [ApiErrorCode.QuoteExpired]:
    'The bridge fee to Base rose to 0.0712 USDC, above the 0.065144 USDC accepted (maxFee). Quote again.',
  [ApiErrorCode.ProviderError]:
    'The USDC bridge refused the transfer: HostError: Error(Contract, #1)',
  [ApiErrorCode.Expired]:
    "This transfer's transaction expired and can no longer be submitted. Build a new transfer.",
};

/** Per-code example overrides for one route, with its own path and messages. */
function cctpExamples(
  path: string,
  codes: readonly ApiErrorCode[],
  messages: Partial<Record<ApiErrorCode, string>> = {},
) {
  return Object.fromEntries(
    codes.map((code) => [
      code,
      {
        path,
        ...(code === ApiErrorCode.NetworkUnsupported
          ? {
              summary:
                'The USDC bridge leaves from Stellar mainnet only; a dev key cannot use this route',
            }
          : {}),
        ...((messages[code] ?? CCTP_MESSAGES[code])
          ? { message: messages[code] ?? CCTP_MESSAGES[code] }
          : {}),
      },
    ]),
  );
}

// URI versioning => /v1/cctp
//
// USDC from Stellar to native USDC elsewhere through the USDC bridge: the
// holder signs one Soroban transaction, the bridge's relayer mints on the
// destination. Every route reaches the shared public key: nothing is stored,
// and what a route answers is either a price, a transaction for the caller to
// sign, or public ledger data.
@ApiTags('cctp')
@Controller({ path: 'cctp', version: '1' })
export class CctpController {
  constructor(private readonly cctp: CctpService) {}

  @Get('routes')
  // A catalogue, the same for every caller of a network.
  @AllowPublicKey()
  @RequirePermissions('swaps:read')
  @ApiOperation({
    summary:
      'The networks USDC can be sent to from Stellar through the USDC bridge (mainnet only)',
    description:
      'Each route is a network where native USDC is minted for USDC burned on ' +
      'Stellar, with its domain and token. EVM networks take an EVM recipient, ' +
      'Solana a wallet address. A dev (testnet) key gets `available: false` ' +
      'and no routes.',
  })
  @ApiOkResponse({ type: CctpRoutesEntity })
  routes(@CurrentConsumer() consumer: GatewayConsumer) {
    return this.cctp.routes(consumer);
  }

  @Post('quote')
  // The bridge's fee table; Solana for whether the recipient's USDC account exists.
  @ApiUpstream('USDC bridge', 'Solana')
  // A pure function of the request; persists nothing.
  @AllowPublicKey()
  @RequirePermissions('swaps:read')
  @RateLimit(CCTP_QUOTE_RATE_LIMIT)
  // Nothing is created: 200, not Nest's default 201 for a POST.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Quote a USDC transfer from Stellar; persists nothing',
    description:
      'Prices `amount` (commission included) from the bridge fee table: the ' +
      'commission, what is burned, `maxFee` (the most the bridge can take out ' +
      'of the burn on the destination) and `amountReceived`, what arrives at ' +
      'worst. A Solana `recipient` whose USDC token account does not exist ' +
      'yet costs more (`recipientSetup`). Mainnet only.',
  })
  @ApiOkResponse({ type: CctpQuoteEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.InvalidAmount,
      ApiErrorCode.NetworkUnsupported,
    ],
    description:
      '`network_unsupported`: a dev (testnet) key. `invalid_amount`: under 1 ' +
      'USDC, over the bridge limit, or not enough to cover the bridge fee. ' +
      '`validation_failed`: `recipient` is not an address the destination takes.',
    examples: cctpExamples('/v1/cctp/quote', [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.InvalidAmount,
      ApiErrorCode.NetworkUnsupported,
    ]),
  })
  quote(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: QuoteCctpDto,
  ) {
    return this.cctp.quote(consumer, dto);
  }

  @Post('transfers')
  // Horizon for the balances, the bridge's fee table, Solana for the
  // recipient's USDC account, the RPC for the ledger and the simulation.
  @ApiUpstream('Horizon', 'USDC bridge', 'Solana', 'Soroban RPC')
  // Builds an unsigned transaction from the request; the wallet signs it.
  @AllowPublicKey()
  @RequirePermissions('swaps:write')
  @RateLimit(CCTP_CREATE_RATE_LIMIT)
  @ApiOperation({
    summary:
      'Create a USDC transfer from Stellar → the unsigned Soroban transaction to sign',
    description:
      'Builds one router `exec` that pays the plan commission, approves exactly ' +
      'the burn to the bridge contract and burns it with a forwarding hook: the ' +
      'bridge relayer mints native USDC to `recipient` and takes its fee out of ' +
      'the mint. The source signs it and pays only the network fee in XLM. ' +
      'Persists nothing: sign `xdr` and send it with `submitToken` to ' +
      '`POST /v1/cctp/transfers/submit`. With `maxFee`, a fee that rose above it ' +
      'is `quote_expired`.',
  })
  @ApiCreatedResponse({ type: CctpTransferEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.InvalidAmount,
      ApiErrorCode.TrustlineMissing,
      ApiErrorCode.InsufficientBalance,
      ApiErrorCode.NetworkUnsupported,
      ApiErrorCode.QuoteExpired,
      ApiErrorCode.ProviderError,
      ApiErrorCode.RouteLegRefused,
    ],
    description:
      '`network_unsupported`: a dev (testnet) key. `validation_failed`: the ' +
      'source account does not exist, or `recipient` is not an address the ' +
      'destination takes. `trustline_missing`: the source does not trust USDC. ' +
      '`insufficient_balance`: it holds less USDC than the transfer takes, or ' +
      'too little XLM for the network fee and its reserve. `invalid_amount`: ' +
      'under 1 USDC, over the bridge limit, or not enough for the bridge fee. ' +
      '`quote_expired`: the bridge fee rose above `maxFee`. `provider_error`: ' +
      'the bridge contract refused the transfer in simulation. ' +
      '`route_leg_refused`: `routeAfter` names no swap this transfer continues.',
    examples: cctpExamples('/v1/cctp/transfers', [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.InvalidAmount,
      ApiErrorCode.TrustlineMissing,
      ApiErrorCode.InsufficientBalance,
      ApiErrorCode.NetworkUnsupported,
      ApiErrorCode.QuoteExpired,
      ApiErrorCode.ProviderError,
      ApiErrorCode.RouteLegRefused,
    ]),
  })
  @ApiErrorResponse({
    status: 409,
    codes: [ApiErrorCode.RouteLegRefused],
    description:
      '`route_leg_refused`: another transfer already continued the swap ' +
      '`routeAfter` names. A rebuild from the same account before the first ' +
      'one reached the ledger is not refused.',
    examples: cctpExamples(
      '/v1/cctp/transfers',
      [ApiErrorCode.RouteLegRefused],
      {
        [ApiErrorCode.RouteLegRefused]:
          'Another leg of this kind already continued the leg routeAfter names: a route charges its commission once.',
      },
    ),
  })
  create(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: CreateCctpTransferDto,
  ) {
    return this.cctp.create(consumer, dto);
  }

  @Post('transfers/submit')
  // Submits through the Soroban RPC and waits for the ledger.
  @ApiUpstream('Soroban RPC')
  // Relays only a transaction this service built for this consumer: the
  // submitToken is a MAC of both, so nobody else's transaction goes through.
  @AllowPublicKey()
  @RequirePermissions('swaps:write')
  @RateLimit(CCTP_SUBMIT_RATE_LIMIT)
  // Relays a transaction; nothing new comes into existence here.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Relay the signed USDC transfer to Stellar mainnet',
    description:
      'The signed XDR must be a transfer `POST /v1/cctp/transfers` built, with ' +
      'the `submitToken` it answered, and carry a signature. Waits up to 30 ' +
      'seconds for the ledger: `SUCCESS` (burned), `FAILED` (applied and ' +
      'failed), `PENDING` (not on a ledger yet; follow the status route) or ' +
      '`ERROR` (refused by the network, with its result codes).',
  })
  @ApiOkResponse({ type: CctpSubmitResultEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [
      ApiErrorCode.ValidationFailed,
      ApiErrorCode.Expired,
      ApiErrorCode.NetworkUnsupported,
    ],
    description:
      '`validation_failed`: `xdr` is not a USDC bridge transfer, carries no ' +
      'signature, or `submitToken` is not the one built for it. `expired`: its ' +
      'time bounds closed; build a new transfer. `network_unsupported`: a dev ' +
      '(testnet) key.',
    examples: cctpExamples(
      '/v1/cctp/transfers/submit',
      [
        ApiErrorCode.ValidationFailed,
        ApiErrorCode.Expired,
        ApiErrorCode.NetworkUnsupported,
      ],
      {
        [ApiErrorCode.ValidationFailed]:
          'submitToken does not match this transaction: submit the transaction POST /v1/cctp/transfers built, with the submitToken it answered.',
      },
    ),
  })
  submit(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Body() dto: SubmitCctpTransferDto,
  ) {
    return this.cctp.submit(consumer, dto);
  }

  @Get('transfers/:hash')
  // The bridge's attestation API, then the ledger before the bridge saw it.
  @ApiUpstream('USDC bridge', 'Soroban RPC')
  // Public data: the ledger and the bridge's attestations are readable by anyone.
  @AllowPublicKey()
  @RequirePermissions('swaps:read')
  @RateLimit(CCTP_STATUS_RATE_LIMIT)
  @ApiParam({
    name: 'hash',
    description: 'The Stellar transaction hash of the transfer (64 hex).',
    example: '117f0dc0595c61fad32e8c0325f9f39269ab79e23e62b64421f706c854990f4d',
  })
  @ApiOperation({
    summary: 'Where a USDC transfer stands, by its Stellar transaction hash',
    description:
      'Reads the bridge attestation API, and the Stellar ledger until the ' +
      'bridge has seen the burn: `pending`, `attesting`, `forwarding`, ' +
      '`complete` (with the destination transaction and what arrived) or ' +
      '`failed`. A transaction that is not a USDC bridge transfer is 404.',
  })
  @ApiOkResponse({ type: CctpTransferStatusEntity })
  @ApiErrorResponse({
    status: 400,
    codes: [ApiErrorCode.ValidationFailed, ApiErrorCode.NetworkUnsupported],
    description:
      '`validation_failed`: `hash` is not 64 hex characters. ' +
      '`network_unsupported`: a dev (testnet) key.',
    examples: cctpExamples(
      '/v1/cctp/transfers/117f0dc0595c61fad32e8c0325f9f39269ab79e23e62b64421f706c854990f4d',
      [ApiErrorCode.ValidationFailed, ApiErrorCode.NetworkUnsupported],
      {
        [ApiErrorCode.ValidationFailed]:
          'hash must be a Stellar transaction hash (64 hex characters)',
      },
    ),
  })
  status(
    @CurrentConsumer() consumer: GatewayConsumer,
    @Param('hash') hash: string,
  ) {
    return this.cctp.status(consumer, hash);
  }
}
