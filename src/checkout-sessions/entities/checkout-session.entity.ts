import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  CHECKOUT_LOCAL_CURRENCIES,
  CHECKOUT_METHODS,
  CHECKOUT_SESSION_STATUSES,
} from '@/checkout-sessions/checkout-sessions.constants';
import { PAYMENT_NETWORKS } from '@/payment-intents/payment-networks';

@ApiSchema({
  description:
    'One way the session can be paid, and the page the buyer pays it on.',
})
export class CheckoutMethodEntity {
  @ApiProperty({
    example: 'crypto',
    enum: CHECKOUT_METHODS,
    description:
      '`crypto`: any wallet on the session’s network, or any token on another network through a deposit address. `local_wallet`: the buyer’s local wallet account, charged the session’s local price into your own account there.',
  })
  method!: string;

  @ApiProperty({
    example: 'https://payments.cosmospay.lat/cmh4x2k9a0001l70g8v5q3z2w',
  })
  url!: string;

  @ApiPropertyOptional({
    example: 'cmh4x2k9a0001l70g8v5q3z2w',
    nullable: true,
    description: '`crypto`: the session’s payment intent.',
  })
  paymentIntentId!: string | null;
}

@ApiSchema({
  description:
    'A purchase to be paid to your wallet, offered to the buyer in every way you can be paid.',
})
export class CheckoutSessionEntity {
  @ApiProperty({ example: '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10' })
  id!: string;

  @ApiProperty({
    example: 'open',
    enum: CHECKOUT_SESSION_STATUSES,
    description:
      '`open` until paid or past `expiresAt`, then `completed` or `expired`. A payment that still lands on an `expired` session completes it.',
  })
  status!: string;

  @ApiProperty({ example: '25.5' })
  amount!: string;

  @ApiPropertyOptional({ example: 'USDC', nullable: true })
  asset!: string | null;

  @ApiPropertyOptional({
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    nullable: true,
  })
  assetIssuer!: string | null;

  @ApiProperty({ example: 'stellar', enum: PAYMENT_NETWORKS })
  chain!: string;

  @ApiProperty({
    example: 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO',
  })
  destination!: string;

  @ApiPropertyOptional({ example: 'Orden 1234', nullable: true })
  description!: string | null;

  @ApiPropertyOptional({ example: 'order_1234', nullable: true })
  reference!: string | null;

  @ApiPropertyOptional({
    example: 'https://payments.cosmospay.lat/cmh4x2k9a0001l70g8v5q3z2w',
    nullable: true,
    description:
      'Where to send the buyer: the page of the session’s first method.',
  })
  url!: string | null;

  @ApiProperty({ type: [CheckoutMethodEntity] })
  methods!: CheckoutMethodEntity[];

  @ApiPropertyOptional({
    example: '25500.00',
    nullable: true,
    description: 'The price in local money, for the methods that charge it.',
  })
  localAmount!: string | null;

  @ApiPropertyOptional({
    example: 'ARS',
    nullable: true,
    enum: CHECKOUT_LOCAL_CURRENCIES,
  })
  localCurrency!: string | null;

  @ApiPropertyOptional({
    example: 'https://shop.example.com/orders/1234/paid',
    nullable: true,
  })
  successUrl!: string | null;

  @ApiPropertyOptional({
    example: 'https://shop.example.com/cart',
    nullable: true,
  })
  cancelUrl!: string | null;

  @ApiPropertyOptional({
    example: 'crypto',
    nullable: true,
    enum: CHECKOUT_METHODS,
  })
  completedMethod!: string | null;

  @ApiPropertyOptional({
    example: '1234567890',
    nullable: true,
    description:
      'The completing method’s own id of the payment: for `local_wallet`, the payment id in your account there. Null for `crypto` (its intent says it).',
  })
  completedReference!: string | null;

  @ApiPropertyOptional({ example: '2026-12-03T15:20:00.000Z', nullable: true })
  completedAt!: string | null;

  @ApiProperty({ example: '2026-12-03T16:00:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ example: '2026-12-03T15:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ example: '2026-12-03T15:20:00.000Z' })
  updatedAt!: string;
}

@ApiSchema({ description: 'A page of your checkout sessions.' })
export class CheckoutSessionListEntity {
  @ApiProperty({ type: [CheckoutSessionEntity] })
  data!: CheckoutSessionEntity[];

  @ApiProperty({ example: 1 })
  total!: number;

  @ApiProperty({ example: 20 })
  take!: number;

  @ApiProperty({ example: 0 })
  skip!: number;
}

@ApiSchema({
  description:
    'A checkout session as its buyer’s page reads it: what to pay, how, and where to go after. No merchant account, wallet or reference.',
})
export class PublicCheckoutSessionEntity {
  @ApiProperty({ example: '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10' })
  id!: string;

  @ApiProperty({ example: 'open', enum: CHECKOUT_SESSION_STATUSES })
  status!: string;

  @ApiProperty({ example: '25.5' })
  amount!: string;

  @ApiPropertyOptional({ example: 'USDC', nullable: true })
  asset!: string | null;

  @ApiPropertyOptional({
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    nullable: true,
  })
  assetIssuer!: string | null;

  @ApiProperty({ example: 'stellar', enum: PAYMENT_NETWORKS })
  chain!: string;

  @ApiPropertyOptional({ example: 'Orden 1234', nullable: true })
  description!: string | null;

  @ApiProperty({ type: [CheckoutMethodEntity] })
  methods!: CheckoutMethodEntity[];

  @ApiPropertyOptional({
    example: '25500.00',
    nullable: true,
    description: 'The price in local money, for the methods that charge it.',
  })
  localAmount!: string | null;

  @ApiPropertyOptional({
    example: 'ARS',
    nullable: true,
    enum: CHECKOUT_LOCAL_CURRENCIES,
  })
  localCurrency!: string | null;

  @ApiPropertyOptional({
    example: 'https://shop.example.com/orders/1234/paid',
    nullable: true,
  })
  successUrl!: string | null;

  @ApiPropertyOptional({
    example: 'https://shop.example.com/cart',
    nullable: true,
  })
  cancelUrl!: string | null;

  @ApiProperty({ example: '2026-12-03T16:00:00.000Z' })
  expiresAt!: string;
}
