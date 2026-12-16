import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { WALLET_CHAINS, type WalletChain } from '@/chains/wallet-chains';
import type { StellarNetwork } from '@/config/configuration';
import { IsWalletChainAddress } from '@/common/validators/is-wallet-chain-address.validator';
import {
  AUTHENTIK_SOURCE_SLUG,
  BACKUP_BOX_MAX_CHARS,
  RETURN_URL_MAX_CHARS,
  WALLET_ADDRESSES_MAX_ENTRIES,
  WALLET_CHAIN_SIGNING,
  WALLET_SIGNATURE_MAX_CHARS,
} from '@/wallet-auth/wallet-auth.constants';

/**
 * The providers a client may name. Lowercase, which is the wire spelling —
 * `providerFromWire` maps it to the enum and refuses everything else.
 */
export const WALLET_AUTH_PROVIDER_VALUES = ['authentik', 'google', 'github'];

/**
 * Stellar public keys are 56 base32 characters opening with `G`. Validated here
 * as SHAPE only; `@/common/stellar-key` decodes and checksums it. Two layers,
 * because the shape check gives a clean 400 naming the field and the decode
 * gives the guarantee.
 */
const STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;

/**
 * An ISO instant in UTC, to the millisecond at most.
 *
 * Pinned rather than left to `Date.parse`, which accepts strings carrying their
 * own offset — "the same instant written differently" is not something a replay
 * window should have to reason about. `signedAtFresh` enforces the same shape;
 * this one only makes the refusal a readable 400.
 */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** base64url, which is what PKCE and every token here is encoded as. */
const BASE64URL = /^[A-Za-z0-9_-]+$/;

@ApiSchema({
  description:
    'Starts an OAuth (PKCE) wallet sign-in with an identity provider.',
})
export class StartWalletOauthDto {
  @ApiProperty({
    enum: WALLET_AUTH_PROVIDER_VALUES,
    example: 'google',
    description: 'The identity provider to sign in with.',
  })
  @IsIn(WALLET_AUTH_PROVIDER_VALUES)
  provider!: string;

  @ApiProperty({
    description:
      'base64url(SHA-256(verifier)), RFC 7636 S256. Keep the verifier on the ' +
      'device: it is what makes a `state` seen in a browser worthless to ' +
      'anyone else, and it is the only thing that can redeem this handshake.',
    example: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  })
  @IsString()
  @MinLength(43)
  @MaxLength(128)
  @Matches(BASE64URL, { message: 'codeChallenge must be base64url' })
  codeChallenge!: string;

  @ApiProperty({
    enum: ['S256'],
    description:
      'RFC 7636 S256, the only method accepted. Declared rather than ignored: ' +
      'the wallet sends it, and an undeclared field is a 400 under ' +
      '`forbidNonWhitelisted`. Pinned rather than defaulted, because `plain` is ' +
      'the one value that would make the verifier no secret at all.',
  })
  @IsIn(['S256'])
  codeChallengeMethod!: string;

  @ApiPropertyOptional({
    description:
      'A native wallet’s own URL: a custom scheme, a universal/app link, or ' +
      '`http://127.0.0.1:<port>/…` from a desktop app. When set, the callback ' +
      'answers `302` to it with `?state=…` (plus `&error=<reason>` on failure) ' +
      'instead of rendering a page, which is what closes the platform’s auth ' +
      'session. Must be listed in the deployment’s `WALLET_AUTH_RETURN_URLS` ' +
      '(a loopback entry matches any port). Only the `state` travels: the ' +
      'handshake is still redeemed with the verifier.',
    example: 'cosmoswallet://auth/done',
  })
  @IsOptional()
  @IsString()
  @MaxLength(RETURN_URL_MAX_CHARS)
  returnTo?: string;

  @ApiPropertyOptional({
    description:
      'Start at one of Authentik’s sources (Google, GitHub…) instead of its ' +
      'login page: an `id` from `sources` on GET /v1/wallet/auth/providers, ' +
      'with `provider: authentik`. The browser goes straight to that provider ' +
      'and comes back through Authentik, so the handshake and its ID token are ' +
      'the same as any Authentik sign-in. Send it only to a deployment that ' +
      'listed it: an older one refuses the unknown field.',
    example: 'google',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  @Matches(AUTHENTIK_SOURCE_SLUG, {
    message: 'source must be an Authentik source slug',
  })
  source?: string;
}

@ApiSchema({
  description:
    'Redeems a finished OAuth sign-in handshake with its PKCE verifier.',
})
export class ClaimWalletOauthDto {
  @ApiProperty({ description: 'The handshake handle, from /oauth/authorize.' })
  @IsString()
  @MaxLength(128)
  state!: string;

  @ApiProperty({
    description:
      'The PKCE verifier this device kept. Never sent anywhere else, and never ' +
      'stored by this service.',
  })
  @IsString()
  @MinLength(43)
  @MaxLength(128)
  @Matches(BASE64URL, { message: 'codeVerifier must be base64url' })
  codeVerifier!: string;

  @ApiPropertyOptional({
    enum: ['sign-in', 'recovery'],
    default: 'sign-in',
    description:
      '`recovery` when the proven identity is going to be presented to the ' +
      'SEP-30 recovery servers. It always routes through an emailed code, even ' +
      'for an email with no account, and only then does the answer carry the ' +
      "provider's `idToken`: a provider proves who consented, not who opened the " +
      'sign-in, and a recovery identity is worth a wallet. The one exception is ' +
      'an existing account signed in through Authentik’s emailed link ' +
      '(`cosmos_inbox_proven: true` in its ID token), which already proved the ' +
      'inbox.',
  })
  @IsOptional()
  @IsIn(['sign-in', 'recovery'])
  purpose?: 'sign-in' | 'recovery';

  @ApiPropertyOptional({
    description:
      'The device binding: the one-time value the callback put in the fragment ' +
      'of its redirect to the wallet’s return URL, after an Authentik emailed ' +
      'sign-in (the poll says `bound`). Only with it does that sign-in skip the ' +
      'code for an existing account. Send it only when the poll said `bound`: an ' +
      'older server refuses the unknown field.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(BASE64URL, { message: 'binding must be base64url' })
  binding?: string;
}

@ApiSchema({ description: 'Starts a wallet sign-in by emailed code.' })
export class StartWalletEmailDto {
  @ApiProperty({
    example: 'someone@example.com',
    description: 'The email address to send the six-digit code to.',
  })
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

@ApiSchema({ description: 'Answers an emailed sign-in code.' })
export class VerifyWalletEmailDto {
  @ApiProperty({
    description: 'The claim token returned by /auth/email/start.',
  })
  @IsString()
  @MaxLength(128)
  claimToken!: string;

  @ApiProperty({ example: '048213', description: 'The six digits emailed.' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be six digits' })
  code!: string;
}

/**
 * The Stellar ledger whose signer list decides a signature by a key that is not
 * the address — a RECOVERED account, re-keyed on ONE ledger. Omit it and the
 * operator's default ledger is read, as before. A name, never a URL: it only
 * picks which of the operator's two configured Horizons is asked.
 */
function LedgerField(): PropertyDecorator {
  return (target, key) => {
    ApiPropertyOptional({
      enum: STELLAR_LEDGERS,
      description:
        "The ledger the account's signers are read from (a recovered account's " +
        'key signs for it on the ledger it was re-keyed on). Omit for the default.',
    })(target, key);
    IsOptional()(target, key);
    IsIn(STELLAR_LEDGERS)(target, key);
  };
}

const STELLAR_LEDGERS: StellarNetwork[] = ['public', 'testnet'];

/**
 * The session token is NOT in this body — it rides in `X-Wallet-Session`, a
 * header of its own because APISIX strips `Authorization` on the way here.
 */
@ApiSchema({
  description:
    "Finishes a wallet sign-in: the wallet's signature over the sign-in challenge, and optionally its backup. The session token travels in `X-Wallet-Session`.",
})
export class FinishWalletSignInDto {
  // The ACCOUNT this identity is attached to. Not necessarily the key that
  // signs: a recovered Stellar account keeps its address and changes its signer.
  @ApiPropertyOptional({
    enum: WALLET_CHAINS,
    default: 'stellar',
    description:
      'Chain the account is on. Omit for Stellar. ' + WALLET_CHAIN_SIGNING,
  })
  @IsOptional()
  @IsIn(WALLET_CHAINS)
  chain?: WalletChain;

  @ApiPropertyOptional({
    description:
      'The account on `chain`, in that network’s own address form (Stellar G…, ' +
      'Solana base58, 0x… on the EVM networks, bc1… or 1… on Bitcoin). Send this ' +
      'or `stellarAddress`, not both.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  @ValidateIf(
    (o: { stellarAddress?: string }) => o.stellarAddress === undefined,
  )
  @IsWalletChainAddress('chain')
  address?: string;

  @ApiPropertyOptional({
    description:
      'The Stellar account (the field’s original name, still accepted for ' +
      'Stellar). New clients send `address`.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    deprecated: true,
  })
  @ValidateIf((o: { address?: string }) => o.address === undefined)
  @IsString()
  @Matches(STELLAR_ADDRESS, {
    message: 'stellarAddress must be a Stellar public key (G…)',
  })
  stellarAddress?: string;

  @ApiProperty({
    example: '2026-01-02T03:04:05Z',
    description:
      "When the challenge was signed: an ISO 8601 instant in UTC (`Z`), at most millisecond precision; it must be close to the server's clock.",
  })
  @IsString()
  @Matches(ISO_INSTANT, { message: 'signedAt must be an ISO instant in UTC' })
  signedAt!: string;

  @ApiProperty({
    description:
      'Signature over the sign-in challenge: base64 ed25519 on Stellar, base64 ' +
      'or base58 ed25519 on Solana, 0x-hex EIP-191 on Monad and Arc. The exact bytes ' +
      'are documented on the operation; a client that rebuilds them from prose ' +
      'is one field-order change away from producing signatures nothing accepts.',
  })
  @IsString()
  @MaxLength(WALLET_SIGNATURE_MAX_CHARS)
  signature!: string;

  @ApiPropertyOptional({
    description:
      "The device's sealed seed box, to keep for the next device: one per " +
      '(chain, address), up to 20 per account. Opaque here: it is sealed under a ' +
      'key derived from a password this service never sees.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(BACKUP_BOX_MAX_CHARS)
  backup?: string;

  @ApiPropertyOptional({
    description:
      'Accepted for older wallets and ignored. Backups are kept per wallet: a box ' +
      'for another address is added beside the ones the account keeps, and a box ' +
      'for the same wallet replaces its own. Nothing is ever discarded to make room.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  replaceBackup?: boolean;

  @LedgerField()
  network?: StellarNetwork;
}

@ApiSchema({
  description:
    "Replaces the sealed backup box of one of the account's wallets, signed by that wallet.",
})
export class ReplaceWalletBackupDto {
  @ApiPropertyOptional({
    enum: WALLET_CHAINS,
    default: 'stellar',
    description:
      'Chain the account is on. Omit for Stellar. ' + WALLET_CHAIN_SIGNING,
  })
  @IsOptional()
  @IsIn(WALLET_CHAINS)
  chain?: WalletChain;

  @ApiPropertyOptional({
    description:
      'The account on `chain`, in that network’s own address form (Stellar G…, ' +
      'Solana base58, 0x… on the EVM networks, bc1… or 1… on Bitcoin). Send this ' +
      'or `stellarAddress`, not both.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  @ValidateIf(
    (o: { stellarAddress?: string }) => o.stellarAddress === undefined,
  )
  @IsWalletChainAddress('chain')
  address?: string;

  @ApiPropertyOptional({
    description:
      'The Stellar account (the field’s original name, still accepted for ' +
      'Stellar). New clients send `address`.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    deprecated: true,
  })
  @ValidateIf((o: { address?: string }) => o.address === undefined)
  @IsString()
  @Matches(STELLAR_ADDRESS, {
    message: 'stellarAddress must be a Stellar public key (G…)',
  })
  stellarAddress?: string;

  @ApiProperty({ description: 'The re-sealed box. Opaque to this service.' })
  @IsString()
  @MaxLength(BACKUP_BOX_MAX_CHARS)
  box!: string;

  @ApiProperty({
    example: '2026-01-02T03:04:05Z',
    description:
      "When the challenge was signed: an ISO 8601 instant in UTC (`Z`), at most millisecond precision; it must be close to the server's clock.",
  })
  @IsString()
  @Matches(ISO_INSTANT, { message: 'signedAt must be an ISO instant in UTC' })
  signedAt!: string;

  @ApiProperty({
    description:
      'Signature over the backup challenge (encoded as for sign-in), which ' +
      "covers the box's SHA-256, so one signature stores exactly one box.",
  })
  @IsString()
  @MaxLength(WALLET_SIGNATURE_MAX_CHARS)
  signature!: string;

  @LedgerField()
  network?: StellarNetwork;
}

/** One entry of `PUT /v1/wallet/addresses`: an address and its own key's signature. */
@ApiSchema({
  description:
    "One of the wallet's addresses, on one chain, with that address's own signature over the addresses challenge.",
})
export class WalletAddressEntryDto {
  @ApiProperty({
    enum: WALLET_CHAINS,
    example: 'solana',
    description:
      'The chain this address is on. Chains past Stellar, Solana, Monad and Arc ' +
      'only in an isolated wallet app.',
  })
  @IsIn(WALLET_CHAINS)
  chain!: WalletChain;

  @ApiProperty({
    description:
      'The wallet’s address on `chain`, derived from the same seed as the account: ' +
      'Stellar G…, Solana base58, 0x… on the EVM networks (stored in its EIP-55 ' +
      'spelling), and each other network’s own address form.',
    example: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV',
  })
  @IsWalletChainAddress('chain')
  address!: string;

  @ApiProperty({
    description:
      'Signature by THIS address’s key over the same challenge the account signs, ' +
      'encoded as for sign-in on its chain.',
  })
  @IsString()
  @MaxLength(WALLET_SIGNATURE_MAX_CHARS)
  signature!: string;
}

/**
 * `PUT /v1/wallet/addresses` — the wallet's address on every chain it derives one
 * on, each proven by its own key. No session: the signatures are the credential.
 */
@ApiSchema({
  description:
    "Records the wallet's address on every chain it derives one on, signed by the account and by each address.",
})
export class ReplaceWalletAddressesDto {
  @ApiPropertyOptional({
    enum: WALLET_CHAINS,
    default: 'stellar',
    description:
      'Chain the account is on. Omit for Stellar. ' + WALLET_CHAIN_SIGNING,
  })
  @IsOptional()
  @IsIn(WALLET_CHAINS)
  chain?: WalletChain;

  @ApiProperty({
    description:
      'The account’s sign-in address on `chain`, in that network’s own address form.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  @IsWalletChainAddress('chain')
  account!: string;

  @ApiProperty({
    example: '2026-01-02T03:04:05Z',
    description:
      "When the challenge was signed: an ISO 8601 instant in UTC (`Z`), at most millisecond precision; it must be close to the server's clock.",
  })
  @IsString()
  @Matches(ISO_INSTANT, { message: 'signedAt must be an ISO instant in UTC' })
  signedAt!: string;

  @ApiProperty({
    description:
      'The account’s signature over the addresses challenge, encoded as for sign-in.',
  })
  @IsString()
  @MaxLength(WALLET_SIGNATURE_MAX_CHARS)
  signature!: string;

  @ApiProperty({
    type: [WalletAddressEntryDto],
    description:
      `From 1 to ${WALLET_ADDRESSES_MAX_ENTRIES} entries, at most one per chain. ` +
      'An entry on the account’s own chain must be the account itself.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(WALLET_ADDRESSES_MAX_ENTRIES)
  @ArrayUnique((entry: { chain?: unknown }) => entry.chain, {
    message: 'addresses must list each chain once',
  })
  @ValidateNested({ each: true })
  @Type(() => WalletAddressEntryDto)
  addresses!: WalletAddressEntryDto[];

  @LedgerField()
  network?: StellarNetwork;
}

/**
 * `POST /v1/wallet/auth/token` — a wallet app's device renews its user's identity
 * token with a signature by the wallet's key. No session, no email.
 */
@ApiSchema({
  description:
    "Renews a wallet app user's identity token, signed by the wallet the account is attached to.",
})
export class RenewWalletAppTokenDto {
  @ApiPropertyOptional({
    enum: WALLET_CHAINS,
    default: 'stellar',
    description:
      'Chain of the wallet that signs. Omit for Stellar. ' +
      WALLET_CHAIN_SIGNING,
  })
  @IsOptional()
  @IsIn(WALLET_CHAINS)
  chain?: WalletChain;

  @ApiProperty({
    description:
      'The wallet on `chain`: the account’s own address or one it backed up in this app.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  @IsWalletChainAddress('chain')
  address!: string;

  @ApiProperty({
    example: '2026-01-02T03:04:05Z',
    description:
      "When the challenge was signed: an ISO 8601 instant in UTC (`Z`), at most millisecond precision; it must be close to the server's clock.",
  })
  @IsString()
  @Matches(ISO_INSTANT, { message: 'signedAt must be an ISO instant in UTC' })
  signedAt!: string;

  @ApiProperty({
    description:
      'Signature over the session challenge documented on the operation, encoded as for sign-in.',
  })
  @IsString()
  @MaxLength(WALLET_SIGNATURE_MAX_CHARS)
  signature!: string;

  @LedgerField()
  network?: StellarNetwork;
}

/**
 * `POST /v1/wallet/recovery/setup` — the operator pays the reserve of an
 * account's two recovery signers. The session token rides in `Authorization`.
 */
@ApiSchema({
  description:
    "Asks the operator to sponsor the reserve of an account's two recovery signers.",
})
export class SponsorRecoverySetupDto {
  @ApiProperty({
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    description: 'The Stellar account (G...) to set the recovery signers on.',
  })
  @IsString()
  @Matches(STELLAR_ADDRESS, {
    message: 'stellarAddress must be a Stellar public key (G…)',
  })
  stellarAddress!: string;

  @ApiProperty({
    type: [String],
    description:
      "The two recovery servers' signers for this account, in role order.",
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @Matches(STELLAR_ADDRESS, {
    each: true,
    message: 'each signer must be a G… address',
  })
  signers!: string[];

  @ApiProperty({
    example: '2026-01-02T03:04:05Z',
    description:
      "When the challenge was signed: an ISO 8601 instant in UTC (`Z`), at most millisecond precision; it must be close to the server's clock.",
  })
  @IsString()
  @Matches(ISO_INSTANT, { message: 'signedAt must be an ISO instant in UTC' })
  signedAt!: string;

  @ApiProperty({
    description: 'base64 ed25519 signature over the recovery-setup challenge.',
  })
  @IsString()
  @MaxLength(128)
  signature!: string;

  /** Also the ledger the setup is built and sponsored on. */
  @LedgerField()
  network?: StellarNetwork;
}
