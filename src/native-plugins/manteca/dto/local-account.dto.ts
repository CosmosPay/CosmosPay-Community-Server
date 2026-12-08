import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength } from 'class-validator';
import {
  ACCOUNT_CURRENCIES,
  type AccountCurrency,
} from '@/native-plugins/manteca/manteca.constants';

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

@ApiSchema({
  description: 'The local currency to open a bank account of your own in.',
})
export class OpenLocalAccountDto {
  @ApiProperty({
    example: 'ARS',
    enum: ACCOUNT_CURRENCIES,
    description:
      'ARS (a CVU, Argentina), BRL (a PIX key, Brazil), MXN (a CLABE, Mexico) or COP (a Bre-B key, Colombia).',
  })
  @Transform(upper)
  @IsIn(ACCOUNT_CURRENCIES)
  currency!: AccountCurrency;
}

export class LocalAccountParamsDto {
  @ApiProperty({
    example: 'cmi9a1b2c0001l70g3h4j5k6m',
    description: 'Cosmos Pay id of the local account.',
  })
  @IsString()
  @MaxLength(64)
  id!: string;
}
