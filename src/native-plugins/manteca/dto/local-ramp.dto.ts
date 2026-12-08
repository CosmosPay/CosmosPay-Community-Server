import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  RAMP_ACCOUNT_TYPES,
  RAMP_AMOUNT_MAX_DIGITS,
  RAMP_AMOUNT_UNITS,
  RAMP_ASSETS,
  RAMP_CRYPTO_NETWORK_IDS,
  RAMP_CURRENCY_CODES,
  RAMP_PAYOUT_NETWORKS,
  RAMP_SIDES,
  RAMP_TOKEN_DECIMALS,
  type RampAmountUnit,
  type RampAsset,
  type RampCryptoNetwork,
  type RampCurrency,
  type RampSide,
} from '@/native-plugins/manteca/manteca.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

/**
 * A decimal amount: at most {@link RAMP_AMOUNT_MAX_DIGITS} whole digits and
 * as many decimals as the token carries (local money is held to two by
 * `amountProblem`, which knows the unit).
 */
const AMOUNT_RE = new RegExp(
  `^\\d{1,${RAMP_AMOUNT_MAX_DIGITS}}(?:\\.\\d{1,${RAMP_TOKEN_DECIMALS}})?$`,
);

/** A bank account, CBU/CVU, alias, PIX key, CLABE or BRE-B key: no spaces inside, no control characters. */
const ACCOUNT_RE = /^[A-Za-z0-9@+._-]{3,64}$/;

/** The terms of an order to price. */
export class RampQuoteQueryDto {
  @ApiProperty({ example: 'buy', enum: RAMP_SIDES })
  @Transform(lower)
  @IsIn(RAMP_SIDES)
  side!: RampSide;

  @ApiProperty({ example: 'USDC', enum: RAMP_ASSETS })
  @Transform(upper)
  @IsIn(RAMP_ASSETS)
  asset!: RampAsset;

  @ApiProperty({ example: 'ARS', enum: RAMP_CURRENCY_CODES })
  @Transform(upper)
  @IsIn(RAMP_CURRENCY_CODES)
  currency!: RampCurrency;

  @ApiProperty({
    example: '15000',
    description:
      'The amount, a decimal string, in the unit `amountUnit` names: local money with at most 2 decimals, the stablecoin with at most 6.',
  })
  @Transform(trim)
  @IsString()
  @Matches(AMOUNT_RE, {
    message: 'amount must be a decimal number with at most 6 decimals',
  })
  amount!: string;

  @ApiPropertyOptional({
    example: 'fiat',
    enum: RAMP_AMOUNT_UNITS,
    default: 'fiat',
    description:
      '`fiat`: `amount` is local money; `token`: `amount` is the stablecoin.',
  })
  @IsOptional()
  @Transform(lower)
  @IsIn(RAMP_AMOUNT_UNITS)
  amountUnit: RampAmountUnit = 'fiat';
}

@ApiSchema({
  description:
    'The person’s own account the local money of a sale is paid to. The partner checks it is in their name; only its last four characters are kept.',
})
export class RampPayoutDto {
  @ApiProperty({
    example: '0000003100010000000001',
    description:
      'The account, by the rail: a CBU, CVU or alias (ARS), a PIX key (BRL), a CLABE (MXN), an account number (CLP, PEN) or a BRE-B key (COP).',
  })
  @Transform(trim)
  @IsString()
  @Matches(ACCOUNT_RE, {
    message:
      'payout.address must be 3 to 64 letters, digits or @ + . _ -, with no spaces',
  })
  address!: string;

  @ApiPropertyOptional({
    example: 'BANK_TRANSFER',
    enum: RAMP_PAYOUT_NETWORKS,
    description:
      'The rail. Defaults to the currency’s own (`BANK_TRANSFER` for ARS, CLP and PEN, `PIX` for BRL, `SPEI` for MXN, `BREB` for COP); COP may also name `BANK_TRANSFER`.',
  })
  @IsOptional()
  @Transform(upper)
  @IsIn(RAMP_PAYOUT_NETWORKS)
  network?: string;

  @ApiPropertyOptional({
    example: '012',
    description: 'The bank’s code: required for CLP.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[0-9A-Za-z]{1,12}$/)
  bankCode?: string;

  @ApiPropertyOptional({
    example: 'CHECKING',
    enum: RAMP_ACCOUNT_TYPES,
    description: 'The account’s type: required for CLP.',
  })
  @IsOptional()
  @Transform(upper)
  @IsIn(RAMP_ACCOUNT_TYPES)
  accountType?: string;
}

/** What opening a purchase or a sale takes. */
@ApiSchema({
  description:
    'A purchase (local money in, the stablecoin out to `address`) or a sale (the stablecoin in, local money out to `payout`), for the verified account holder.',
})
export class OpenRampDto extends RampQuoteQueryDto {
  @ApiProperty({
    example: 'SOLANA',
    enum: RAMP_CRYPTO_NETWORK_IDS,
    description:
      'The network the stablecoin is delivered on (a purchase) or sent from (a sale). Not every stablecoin is on every network, and a sale cannot be funded on `STELLAR` yet.',
  })
  @Transform(upper)
  @IsIn(RAMP_CRYPTO_NETWORK_IDS)
  network!: RampCryptoNetwork;

  @ApiPropertyOptional({
    example: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    description:
      'A purchase only: the account on `network` the stablecoin is delivered to, normally your own wallet’s.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(128)
  address?: string;

  @ApiPropertyOptional({ type: () => RampPayoutDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RampPayoutDto)
  payout?: RampPayoutDto;
}

export class RampParamsDto {
  @ApiProperty({
    example: 'cmi8w3r5t0001l70g2y7c9d4e',
    description: 'Cosmos Pay id of the ramp.',
  })
  @IsString()
  @MaxLength(64)
  id!: string;
}
