import {
  ApiProperty,
  ApiPropertyOptional,
  ApiSchema,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { DEFAULT_CHAIN } from '@/chains/chains.constants';
import { WALLET_CHAINS, type WalletChain } from '@/chains/wallet-chains';
import { RETURN_URL_MAX_CHARS } from '@/wallet-auth/wallet-auth.constants';
import {
  WALLET_APP_LOGO_URL_MAX_CHARS,
  WALLET_APP_MAX_ORIGINS,
  WALLET_APP_MAX_RETURN_URLS,
  WALLET_APP_METHODS,
  WALLET_APP_MODES,
  WALLET_APP_NAME_MAX_CHARS,
  WALLET_APP_OAUTH_CLIENT_ID_MAX_CHARS,
  WALLET_APP_OAUTH_CLIENT_SECRET_MAX_CHARS,
  WALLET_APP_ORIGIN_MAX_CHARS,
  WALLET_APP_REVIEW_REQUEST_MAX_CHARS,
  WALLET_APP_REVIEW_REQUEST_MIN_CHARS,
  WALLET_APP_STATUSES,
  type WalletAppMethod,
  type WalletAppModeWire,
  type WalletAppStatusWire,
} from '@/wallet-apps/wallet-apps.constants';

@ApiSchema({
  description:
    'Registers an app that signs its own users in with Cosmos wallet sign-in.',
})
export class CreateWalletAppDto {
  @ApiProperty({
    example: 'Acme Rewards',
    description:
      'Shown to the app’s users: in the subject and body of the sign-in emails.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(WALLET_APP_NAME_MAX_CHARS)
  // It goes into an email subject: a line break there is a header of its own.
  @Matches(/^[^\p{Cc}]+$/u, {
    message: 'name must not contain control characters',
  })
  name!: string;

  @ApiPropertyOptional({
    example: 'https://acme.example/logo.png',
    description:
      "An https image the developer platform shows for the app. The sign-in code email shows it beside the app's name only once its domain proves the app is its own: `/.well-known/cosmos-pay.json` on the logo's origin listing the app's id in `walletApps`, read whenever an update sends the logo (`logoInEmail`).",
  })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(WALLET_APP_LOGO_URL_MAX_CHARS)
  logoUrl?: string;

  @ApiProperty({
    enum: WALLET_APP_MODES,
    example: 'isolated',
    description:
      '`isolated`: a wallet per app, created in the app’s own page, that no other app ' +
      'sees. `shared`: the person’s own Cosmos Pay Wallet, the same in every app, ' +
      'signed in and holding its keys on Cosmos’ own site. Fixed at creation.',
  })
  @IsIn(WALLET_APP_MODES)
  mode!: WalletAppModeWire;

  @ApiProperty({
    type: [String],
    example: ['https://acme.example', 'http://localhost:5173'],
    description:
      'Exact origins (scheme, host, optional port) the app’s pages call the sign-in ' +
      'from, compared with the browser’s `Origin` header. `https`, or `http` on ' +
      'localhost only.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WALLET_APP_MAX_ORIGINS)
  @IsString({ each: true })
  @MaxLength(WALLET_APP_ORIGIN_MAX_CHARS, { each: true })
  allowedOrigins!: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ['https://acme.example/auth/done'],
    description:
      'Pages the provider callback may send the browser back to (`returnTo`). Each ' +
      'must keep its URL fragment to itself: a one-time binding value can arrive in ' +
      'it. Empty: the callback shows a page that closes the window.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(WALLET_APP_MAX_RETURN_URLS)
  @IsString({ each: true })
  @MaxLength(RETURN_URL_MAX_CHARS, { each: true })
  returnUrls?: string[];

  @ApiProperty({
    enum: WALLET_APP_METHODS,
    isArray: true,
    example: ['google', 'email'],
    description:
      'Sign-in methods the app offers. A method appears only where this deployment ' +
      'has it too (GET /v1/wallet/auth/providers with `X-Cosmos-App`).',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(WALLET_APP_METHODS, { each: true })
  methods!: WalletAppMethod[];

  @ApiPropertyOptional({
    enum: WALLET_CHAINS,
    isArray: true,
    example: ['solana', 'stellar'],
    default: [DEFAULT_CHAIN],
    description:
      'The chains the app’s users hold wallets on, at least one: any network payment ' +
      'links settle on but Aleo in an isolated app; Stellar, Solana, Monad and Arc in ' +
      'a shared app, whose users sign in with the Cosmos Pay Wallet. A sign-in ' +
      'attaches a new wallet only on these, and the identity token lists only the ' +
      'wallets on these. Omitted on create: Stellar, as wherever a request names no ' +
      'chain. A chain removed later keeps its users’ wallets and backups, and only ' +
      'hides them from the app.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(WALLET_CHAINS, { each: true })
  chains?: WalletChain[];

  @ApiPropertyOptional({
    example:
      'A loyalty program: members spend points from the Cosmos Pay Wallet they already use.',
    description:
      'Required for a `shared` app, refused for an `isolated` one: what the app is ' +
      'and why its users should sign in with their own Cosmos Pay Wallet. Cosmos ' +
      'reviews it before the app can sign anyone in.',
    minLength: WALLET_APP_REVIEW_REQUEST_MIN_CHARS,
    maxLength: WALLET_APP_REVIEW_REQUEST_MAX_CHARS,
  })
  @ValidateIf((o: CreateWalletAppDto) => o.mode === 'shared')
  @IsString()
  @MinLength(WALLET_APP_REVIEW_REQUEST_MIN_CHARS)
  @MaxLength(WALLET_APP_REVIEW_REQUEST_MAX_CHARS)
  reviewRequest?: string;
}

@ApiSchema({
  description:
    'Changes an app. Every field is optional; `mode` is fixed at creation and only its current value is accepted.',
})
export class UpdateWalletAppDto extends PartialType(
  OmitType(CreateWalletAppDto, ['reviewRequest'] as const),
) {
  @ApiPropertyOptional({
    enum: WALLET_APP_STATUSES,
    description:
      '`disabled` stops every sign-in and token renewal for the app. Its users and ' +
      'their backups are kept, and `active` brings them back.',
  })
  @IsOptional()
  @IsIn(WALLET_APP_STATUSES)
  status?: WalletAppStatusWire;
}

/** Page bounds for an app's user list. */
export class QueryWalletAppUsersDto {
  @ApiPropertyOptional({
    default: 50,
    maximum: 100,
    description: 'Page size: how many users to return (1 to 100).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take: number = 50;

  @ApiPropertyOptional({
    default: 0,
    description: 'How many users to skip before this page (offset).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip: number = 0;
}

@ApiSchema({
  description:
    'Asks Cosmos to review a shared app again, after a rejection or with a better reason.',
})
export class RequestWalletAppReviewDto {
  @ApiProperty({
    example:
      'A loyalty program: members spend points from the Cosmos Pay Wallet they already use.',
    description:
      'What the app is and why its users should sign in with their own Cosmos Pay Wallet.',
    minLength: WALLET_APP_REVIEW_REQUEST_MIN_CHARS,
    maxLength: WALLET_APP_REVIEW_REQUEST_MAX_CHARS,
  })
  @IsString()
  @MinLength(WALLET_APP_REVIEW_REQUEST_MIN_CHARS)
  @MaxLength(WALLET_APP_REVIEW_REQUEST_MAX_CHARS)
  request!: string;
}

@ApiSchema({ description: 'Rotates an app’s identity token signing key.' })
export class RotateWalletAppKeyDto {
  @ApiPropertyOptional({
    default: false,
    description:
      '`false`: the previous key stays in the key set until every token it signed ' +
      'has expired, so nobody is signed out. `true`: it is dropped at once and ' +
      'every token it signed stops verifying as backends refetch the key set. ' +
      'Use `true` when the key may have leaked.',
  })
  @IsOptional()
  @IsBoolean()
  revokePrevious?: boolean;
}

@ApiSchema({
  description:
    'The app’s own OAuth client for one provider, from the provider’s developer console.',
})
export class SaveWalletAppOAuthClientDto {
  @ApiProperty({
    example: '1234567890-abc123.apps.googleusercontent.com',
    description: 'The OAuth client id. Public, and answered back on reads.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(WALLET_APP_OAUTH_CLIENT_ID_MAX_CHARS)
  @Matches(/^\S+$/, { message: 'clientId must not contain spaces' })
  clientId!: string;

  @ApiProperty({
    example: 'GOCSPX-example-secret',
    description:
      'The OAuth client secret. Write-only: it is handed to the sign-in provider ' +
      'and never stored here or answered back. Send it again to change it.',
    writeOnly: true,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(WALLET_APP_OAUTH_CLIENT_SECRET_MAX_CHARS)
  @Matches(/^\S+$/, { message: 'clientSecret must not contain spaces' })
  clientSecret!: string;
}
