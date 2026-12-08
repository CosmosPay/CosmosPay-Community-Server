import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ACCOUNT_CURRENCIES,
  ACCOUNT_STATUSES,
  ACCOUNT_TRANSFER_DIRECTIONS,
  ACCOUNT_TRANSFER_STATUSES,
} from '@/native-plugins/manteca/manteca.constants';

@ApiSchema({
  description:
    'What you share to be paid into a local account: its account number or key, its alias and, in Brazil, its PIX code.',
})
export class LocalAccountDetailsEntity {
  @ApiPropertyOptional({
    example: 'BANK_TRANSFER',
    nullable: true,
    description:
      'The network it is reached on: `BANK_TRANSFER` (a CVU), `PIX`, `BREB`, or the bank behind a CLABE.',
  })
  rail!: string | null;

  @ApiProperty({
    example: '0000003100098765432100',
    description: 'The CVU, PIX key, CLABE or Bre-B key.',
  })
  address!: string;

  @ApiPropertyOptional({ example: 'ANA.COSMOS.ARS', nullable: true })
  alias!: string | null;

  @ApiPropertyOptional({
    example: '00020126580014br.gov.bcb.pix0136a1b2c3d4',
    nullable: true,
    description:
      'Brazil: a static PIX copy-and-paste code with no amount, to show as a QR.',
  })
  qrCode!: string | null;
}

@ApiSchema({
  description:
    'A bank account of your own in local money, opened through the regional payments partner.',
})
export class LocalAccountEntity {
  @ApiProperty({ example: 'cmi9a1b2c0001l70g3h4j5k6m' })
  id!: string;

  @ApiProperty({ example: 'ARS', enum: ACCOUNT_CURRENCIES })
  currency!: string;

  @ApiProperty({
    example: 'active',
    enum: ACCOUNT_STATUSES,
    description:
      '`pending` while the bank registers it, `active` (it receives money), `failed` (open it again to retry) or `inactive` (closed).',
  })
  status!: string;

  @ApiPropertyOptional({
    type: LocalAccountDetailsEntity,
    nullable: true,
    description: 'Null until the account is `active`.',
  })
  details!: LocalAccountDetailsEntity | null;

  @ApiProperty({ example: '2026-12-03T15:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ example: '2026-12-03T15:00:05.000Z' })
  updatedAt!: string;
}

@ApiSchema({ description: 'A page of your local accounts.' })
export class LocalAccountListEntity {
  @ApiProperty({ type: [LocalAccountEntity] })
  data!: LocalAccountEntity[];

  @ApiProperty({ example: 1 })
  total!: number;

  @ApiProperty({ example: 20 })
  take!: number;

  @ApiProperty({ example: 0 })
  skip!: number;
}

@ApiSchema({
  description:
    'Money into or out of a local account. Of the other side, only the last four characters of its account are kept.',
})
export class LocalAccountTransferEntity {
  @ApiProperty({ example: 'cmi9a1b2c0002l70g3h4j5k6n' })
  id!: string;

  @ApiProperty({ example: 'deposit', enum: ACCOUNT_TRANSFER_DIRECTIONS })
  direction!: string;

  @ApiProperty({
    example: 'completed',
    enum: ACCOUNT_TRANSFER_STATUSES,
    description:
      '`pending`, `completed` (a partial return keeps it `completed` with a lower `filledAmount`) or `cancelled` (rejected, or returned in full).',
  })
  status!: string;

  @ApiProperty({ example: 'ARS', enum: ACCOUNT_CURRENCIES })
  currency!: string;

  @ApiProperty({ example: '50000' })
  amount!: string;

  @ApiProperty({
    example: '50000',
    description: 'What is still delivered after returns.',
  })
  filledAmount!: string;

  @ApiPropertyOptional({
    example: '5678',
    nullable: true,
    description: 'The last four characters of the other side’s account.',
  })
  counterpartyHint!: string | null;

  @ApiProperty({ example: '2026-12-03T15:10:00.000Z' })
  createdAt!: string;

  @ApiProperty({ example: '2026-12-03T15:10:05.000Z' })
  updatedAt!: string;
}

@ApiSchema({ description: 'A page of a local account’s transfers.' })
export class LocalAccountTransferListEntity {
  @ApiProperty({ type: [LocalAccountTransferEntity] })
  data!: LocalAccountTransferEntity[];

  @ApiProperty({ example: 1 })
  total!: number;

  @ApiProperty({ example: 20 })
  take!: number;

  @ApiProperty({ example: 0 })
  skip!: number;
}
