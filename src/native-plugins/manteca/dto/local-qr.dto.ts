import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  QR_COUNTRY_CODES,
  QR_DESTINATION_MAX,
  QR_PHONE_NETWORKS,
  RAMP_AMOUNT_MAX_DIGITS,
  RAMP_ASSETS,
  RAMP_CRYPTO_NETWORK_IDS,
  RAMP_FIAT_DECIMALS,
  type QrCountry,
  type RampAsset,
  type RampCryptoNetwork,
} from '@/native-plugins/manteca/manteca.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** A QR payload, key, phone or alias on one line: no control character, no line or paragraph separator. */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const DESTINATION_RE = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]{3,}$/;

const LOCAL_AMOUNT_RE = new RegExp(
  `^\\d{1,${RAMP_AMOUNT_MAX_DIGITS}}(?:\\.\\d{1,${RAMP_FIAT_DECIMALS}})?$`,
);

/** What a payer scanned or typed. */
@ApiSchema({
  description:
    'A merchant’s QR or payment key to pay in local money, and the stablecoin to pay it with.',
})
export class PreviewQrDto {
  @ApiProperty({
    example:
      '00020101021140200010com.yacare02022350150011336972350495204739953030325802AR5910HAVANNA SA6012BUENOS AIRES81220010com.yacare0204Y2156304E401',
    description:
      'The QR’s text as scanned (QR 3.0, PIX copy-and-paste, Bre-B, Peru, Paraguay, Bolivia), or a payment key: a PIX key, a Bre-B key, a Peruvian phone, a Paraguayan alias. Only its SHA-256 is kept.',
  })
  @Transform(trim)
  @IsString()
  @MaxLength(QR_DESTINATION_MAX)
  @Matches(DESTINATION_RE, {
    message: 'destination must be the QR text or key, on one line',
  })
  destination!: string;

  @ApiProperty({ example: 'USDT', enum: RAMP_ASSETS })
  @Transform(upper)
  @IsIn(RAMP_ASSETS)
  asset!: RampAsset;

  @ApiProperty({
    example: 'SOLANA',
    enum: RAMP_CRYPTO_NETWORK_IDS,
    description:
      'The network you send the stablecoin from, when the payment waits for it. Not `STELLAR` yet.',
  })
  @Transform(upper)
  @IsIn(RAMP_CRYPTO_NETWORK_IDS)
  network!: RampCryptoNetwork;

  @ApiPropertyOptional({
    example: '15000',
    description:
      'Local money, for a QR or key with no amount of its own (an open-amount QR, a PIX key, a phone, an alias). At most 2 decimals.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(LOCAL_AMOUNT_RE, {
    message: 'amount must be a decimal number with at most 2 decimals',
  })
  amount?: string;

  @ApiPropertyOptional({
    example: 'CO',
    enum: QR_COUNTRY_CODES,
    description:
      'The country, for a key that does not say it: required for a Bre-B email key (`CO`) and a Paraguayan CI, RUC or email alias (`PY`).',
  })
  @IsOptional()
  @Transform(upper)
  @IsIn(QR_COUNTRY_CODES)
  country?: QrCountry;

  @ApiPropertyOptional({
    example: 'YAPE',
    enum: QR_PHONE_NETWORKS,
    description: 'A Peruvian phone: the wallet it is paid through.',
  })
  @IsOptional()
  @Transform(upper)
  @IsIn(QR_PHONE_NETWORKS)
  phoneNetwork?: string;
}

export class QrPaymentParamsDto {
  @ApiProperty({
    example: 'cmi9a1b2c0001l70g3h4j5k6m',
    description: 'Cosmos Pay id of the QR payment.',
  })
  @IsString()
  @MaxLength(64)
  id!: string;
}
