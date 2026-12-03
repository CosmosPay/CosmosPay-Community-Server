import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { IsString, IsUrl, MaxLength } from 'class-validator';
import { LOCAL_WALLET_RETURN_URL_MAX } from '@/native-plugins/mercadopago/mercadopago.constants';

@ApiSchema({
  description:
    'Where to send you back once you authorized (or refused) the connection of your local wallet account.',
})
export class ConnectLocalWalletDto {
  @ApiProperty({
    description:
      'Your page (https). You come back to it with `local_wallet=connected`, or `local_wallet=error` and a `reason`: `denied`, `exchange_failed`, `unsupported_country`, `test_account` (a test account on mainnet) or `live_account` (a real one on the test network).',
    example: 'https://shop.example.com/settings/payments',
  })
  @IsString()
  @MaxLength(LOCAL_WALLET_RETURN_URL_MAX)
  @IsUrl(
    {
      protocols: ['https'],
      require_protocol: true,
      require_tld: true,
      disallow_auth: true,
    },
    { message: 'returnUrl must be an https URL' },
  )
  returnUrl!: string;
}
