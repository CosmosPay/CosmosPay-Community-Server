import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  RAMP_AMOUNT_UNITS,
  RAMP_ASSETS,
  RAMP_CRYPTO_NETWORK_IDS,
  RAMP_CURRENCY_CODES,
  RAMP_PAYOUT_NETWORKS,
  RAMP_SIDES,
  RAMP_STATUSES,
} from '@/native-plugins/manteca/manteca.constants';

@ApiSchema({
  description:
    'The current price of an order and its other side. Indicative: the order prices again when it runs.',
})
export class RampQuoteEntity {
  @ApiProperty({ example: 'buy', enum: RAMP_SIDES })
  side!: string;

  @ApiProperty({ example: 'USDC', enum: RAMP_ASSETS })
  asset!: string;

  @ApiProperty({ example: 'ARS', enum: RAMP_CURRENCY_CODES })
  currency!: string;

  @ApiProperty({
    example: '1215.5',
    description:
      'Local money per stablecoin, with your fees when your verification exists: what a purchase pays, or what a sale receives.',
  })
  price!: string;

  @ApiProperty({ example: '15000', description: 'The local money side.' })
  fiatAmount!: string;

  @ApiProperty({ example: '12.3406', description: 'The stablecoin side.' })
  tokenAmount!: string;

  @ApiProperty({ example: '2026-12-03T15:00:00.000Z' })
  at!: Date;
}

@ApiSchema({ description: 'Where to send the money for a ramp to go ahead.' })
export class RampDepositEntity {
  @ApiProperty({
    example: 'fiat',
    enum: ['fiat', 'crypto'],
    description:
      '`fiat`: transfer local money to `address` (a bank account, alias or payment code). `crypto`: send the stablecoin on `network` to `address`.',
  })
  kind!: string;

  @ApiProperty({
    example: 'ARS',
    description: 'What to send: the currency or the stablecoin.',
  })
  asset!: string;

  @ApiPropertyOptional({
    example: '15000',
    nullable: true,
    description: 'How much to send; null until priced.',
  })
  amount!: string | null;

  @ApiProperty({ example: '0000003100099999999999' })
  address!: string;

  @ApiPropertyOptional({ example: 'cosmos.ana.ars', nullable: true })
  alias!: string | null;

  @ApiPropertyOptional({
    example: null,
    nullable: true,
    enum: RAMP_CRYPTO_NETWORK_IDS,
    description: 'The network to send the stablecoin on; null for local money.',
  })
  network!: string | null;

  @ApiPropertyOptional({
    example: '2026-12-03T16:00:00.000Z',
    nullable: true,
    description: 'Until when the deposit is awaited, when the partner says.',
  })
  expiresAt!: Date | null;
}

@ApiSchema({ description: 'The account a sale is paid out to.' })
export class RampPayoutEntity {
  @ApiProperty({ example: 'BANK_TRANSFER', enum: RAMP_PAYOUT_NETWORKS })
  network!: string;

  @ApiProperty({
    example: '0001',
    description: 'The account’s last four characters.',
  })
  accountHint!: string;
}

@ApiSchema({
  description:
    'A purchase or a sale of a stablecoin for local money, run by the regional payments partner.',
})
export class RampEntity {
  @ApiProperty({ example: 'cmi8w3r5t0001l70g2y7c9d4e' })
  id!: string;

  @ApiProperty({ example: 'buy', enum: RAMP_SIDES })
  side!: string;

  @ApiProperty({
    example: 'awaiting_deposit',
    enum: RAMP_STATUSES,
    description:
      '`creating` until the partner answers, `awaiting_deposit` while it waits for the money at `deposit`, `processing` once it arrived, then `completed` or `cancelled` (money that arrived is refunded by the partner).',
  })
  status!: string;

  @ApiProperty({ example: 'USDC', enum: RAMP_ASSETS })
  asset!: string;

  @ApiProperty({ example: 'ARS', enum: RAMP_CURRENCY_CODES })
  currency!: string;

  @ApiProperty({ example: 'SOLANA', enum: RAMP_CRYPTO_NETWORK_IDS })
  network!: string;

  @ApiPropertyOptional({
    example: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    nullable: true,
    description: 'A purchase: where the stablecoin is delivered.',
  })
  address!: string | null;

  @ApiPropertyOptional({ type: RampPayoutEntity, nullable: true })
  payout!: RampPayoutEntity | null;

  @ApiProperty({ example: 'fiat', enum: RAMP_AMOUNT_UNITS })
  amountUnit!: string;

  @ApiProperty({
    example: '15000',
    description: 'The amount asked, in `amountUnit`.',
  })
  amount!: string;

  @ApiPropertyOptional({ example: '15000', nullable: true })
  fiatAmount!: string | null;

  @ApiPropertyOptional({ example: '12.3406', nullable: true })
  tokenAmount!: string | null;

  @ApiPropertyOptional({ example: '1215.5', nullable: true })
  price!: string | null;

  @ApiPropertyOptional({ type: RampDepositEntity, nullable: true })
  deposit!: RampDepositEntity | null;

  @ApiProperty({
    example: [],
    type: [String],
    description:
      'The partner’s error codes for a failing step (`C3`), for support. Empty while healthy.',
  })
  errorCodes!: string[];

  @ApiProperty({ example: '2026-12-03T15:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ example: '2026-12-03T15:00:05.000Z' })
  updatedAt!: Date;
}

export class RampListEntity {
  @ApiProperty({ type: [RampEntity] })
  data!: RampEntity[];

  @ApiProperty({ example: 1 })
  total!: number;

  @ApiProperty({ example: 20 })
  take!: number;

  @ApiProperty({ example: 0 })
  skip!: number;
}
