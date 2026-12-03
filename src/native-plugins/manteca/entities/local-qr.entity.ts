import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  QR_PAYMENT_STATUSES,
  RAMP_ASSETS,
  RAMP_CRYPTO_NETWORK_IDS,
} from '@/native-plugins/manteca/manteca.constants';

@ApiSchema({
  description: 'The merchant the QR or key pays, as the partner decoded it.',
})
export class QrRecipientEntity {
  @ApiPropertyOptional({ example: 'HAVANNA SA', nullable: true })
  name!: string | null;

  @ApiPropertyOptional({
    example: '678',
    nullable: true,
    description: 'The last three digits of the merchant’s tax id.',
  })
  taxIdHint!: string | null;
}

@ApiSchema({
  description:
    'Where to send the stablecoin while the payment waits for it: your own deposit address at the partner, on the network you chose.',
})
export class QrDepositEntity {
  @ApiProperty({ example: 'USDT', enum: RAMP_ASSETS })
  asset!: string;

  @ApiPropertyOptional({ example: '12', nullable: true })
  amount!: string | null;

  @ApiProperty({ example: '7xDepositAddressOfThePerson' })
  address!: string;

  @ApiProperty({ example: 'SOLANA', enum: RAMP_CRYPTO_NETWORK_IDS })
  network!: string;
}

@ApiSchema({
  description:
    'A merchant’s QR or payment key paid in local money from your stablecoin, through the regional payments partner.',
})
export class QrPaymentEntity {
  @ApiProperty({ example: 'cmi9a1b2c0001l70g3h4j5k6m' })
  id!: string;

  @ApiProperty({
    example: 'previewed',
    enum: QR_PAYMENT_STATUSES,
    description:
      '`previewed` until paid (`expired` past `expiresAt`), then `creating`, `awaiting_deposit` (send the stablecoin to `deposit`), `processing`, `completed` or `cancelled` (a full refund reads `cancelled` too).',
  })
  status!: string;

  @ApiPropertyOptional({
    example: 'QR3',
    nullable: true,
    description: 'The rail the partner pays it through.',
  })
  rail!: string | null;

  @ApiProperty({ type: QrRecipientEntity })
  recipient!: QrRecipientEntity;

  @ApiPropertyOptional({ example: 'ARS', nullable: true })
  localCurrency!: string | null;

  @ApiPropertyOptional({
    example: '15000',
    nullable: true,
    description: 'What the merchant receives.',
  })
  localAmount!: string | null;

  @ApiProperty({ example: 'USDT', enum: RAMP_ASSETS })
  asset!: string;

  @ApiPropertyOptional({
    example: '12',
    nullable: true,
    description: 'What it costs in the stablecoin.',
  })
  assetAmount!: string | null;

  @ApiPropertyOptional({ example: '1250.5', nullable: true })
  price!: string | null;

  @ApiProperty({
    example: '2026-12-03T15:04:30.000Z',
    description: 'Until when the preview may be paid at this price.',
  })
  expiresAt!: Date;

  @ApiPropertyOptional({ type: QrDepositEntity, nullable: true })
  deposit!: QrDepositEntity | null;

  @ApiPropertyOptional({
    example: null,
    nullable: true,
    description: 'What the merchant’s side refunded, in the stablecoin.',
  })
  refundedAmount!: string | null;

  @ApiProperty({ example: [], type: [String] })
  errorCodes!: string[];

  @ApiProperty({ example: '2026-12-03T15:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ example: '2026-12-03T15:00:00.000Z' })
  updatedAt!: Date;
}

export class QrPaymentListEntity {
  @ApiProperty({ type: [QrPaymentEntity] })
  data!: QrPaymentEntity[];

  @ApiProperty({ example: 1 })
  total!: number;

  @ApiProperty({ example: 20 })
  take!: number;

  @ApiProperty({ example: 0 })
  skip!: number;
}
