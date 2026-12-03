import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { CHECKOUT_LOCAL_CURRENCIES } from '@/checkout-sessions/checkout-sessions.constants';

@ApiSchema({
  description:
    'The page where you authorize the connection of your local wallet account, for the next ten minutes.',
})
export class LocalWalletAuthorizationEntity {
  @ApiProperty({
    description:
      'Send your browser here. It comes back to `returnUrl` when you are done.',
    example: 'https://auth.example.com/authorization?client_id=123&state=...',
  })
  authorizationUrl!: string;

  @ApiProperty({ example: '2026-12-04T12:10:00.000Z' })
  expiresAt!: string;
}

@ApiSchema({
  description:
    'Your local wallet account on this key’s network: where the `local_wallet` method of your checkout sessions is paid.',
})
export class LocalWalletConnectionEntity {
  @ApiProperty({ example: true })
  connected!: boolean;

  @ApiPropertyOptional({
    example: '241983636',
    nullable: true,
    description: 'The id of your account there.',
  })
  accountId!: string | null;

  @ApiPropertyOptional({
    example: 'ARS',
    nullable: true,
    enum: CHECKOUT_LOCAL_CURRENCIES,
    description:
      'The currency your account is charged in: the method is offered on sessions whose `localCurrency` is this one.',
  })
  currency!: string | null;

  @ApiPropertyOptional({
    example: true,
    nullable: true,
    description:
      'False for a test account (the test network connects those only).',
  })
  liveMode!: boolean | null;

  @ApiPropertyOptional({ example: '2026-12-04T12:00:00.000Z', nullable: true })
  connectedAt!: string | null;

  @ApiPropertyOptional({
    example: '2027-06-02T12:00:00.000Z',
    nullable: true,
    description:
      'When the access to your account expires unless renewed; it is renewed well before.',
  })
  expiresAt!: string | null;
}
