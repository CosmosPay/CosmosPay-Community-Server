import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CHECKOUT_DESCRIPTION_MAX,
  CHECKOUT_LOCAL_AMOUNT_MAX_DIGITS,
  CHECKOUT_LOCAL_CURRENCIES,
  type CheckoutLocalCurrency,
  CHECKOUT_REFERENCE_MAX,
  CHECKOUT_SESSION_MAX_MINUTES,
  CHECKOUT_SESSION_MIN_MINUTES,
  CHECKOUT_URL_MAX,
} from '@/checkout-sessions/checkout-sessions.constants';
import { IsDecimalAmount } from '@/common/validators/is-decimal-amount.validator';
import {
  IsPaymentAddress,
  IsPaymentAssetIssuer,
} from '@/payment-intents/is-payment-address.validator';
import {
  PAYMENT_NETWORKS,
  type PaymentNetwork,
} from '@/payment-intents/payment-networks';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * One line, as a buyer or a log reads it: no control character, no line or
 * paragraph separator, no bidirectional mark, override or isolate.
 */
const SINGLE_LINE_RE =
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  /^[^\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/;

/** A positive local price: up to ten integer digits and two decimals (the currency decides how many it takes). */
const LOCAL_AMOUNT_RE = new RegExp(
  `^(?!0+(?:\\.0+)?$)\\d{1,${CHECKOUT_LOCAL_AMOUNT_MAX_DIGITS}}(?:\\.\\d{1,2})?$`,
);

/** Only https pages the buyer is sent to: no credentials, a real host. */
const URL_OPTIONS = {
  protocols: ['https'],
  require_protocol: true,
  require_tld: true,
  disallow_auth: true,
};

@ApiSchema({
  description:
    'A purchase to be paid to your wallet: the amount, the network, the address and the asset it reaches you in, and where the buyer goes after.',
})
export class CreateCheckoutSessionDto {
  @ApiPropertyOptional({
    enum: PAYMENT_NETWORKS,
    default: 'stellar',
    description:
      'Network your wallet receives the payment on. Omit for Stellar. The tier (mainnet or test network) is the one your API key is for.',
  })
  @IsOptional()
  @IsIn(PAYMENT_NETWORKS)
  chain?: PaymentNetwork;

  @ApiProperty({
    description: 'Your wallet on that network, in its own format.',
    example: 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO',
  })
  @IsPaymentAddress('chain')
  destination!: string;

  @ApiProperty({
    description:
      'What you receive, in the asset’s own units: at most 7 decimals on Stellar, elsewhere the asset’s own decimals.',
    example: '25.50',
  })
  @IsString()
  @IsDecimalAmount('chain')
  amount!: string;

  @ApiPropertyOptional({
    description:
      'Asset code you receive (`USDC`). Omit for the network’s coin. As in `POST /v1/payment-intents/pay`.',
    example: 'USDC',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9]{1,12}$/, {
    message: 'assetCode must be 1-12 alphanumeric characters',
  })
  assetCode?: string;

  @ApiPropertyOptional({
    description:
      'Stellar: the issuer. Solana: the mint. EVM networks: the token contract. Omit for the network’s coin.',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  @IsOptional()
  @IsPaymentAssetIssuer('chain')
  assetIssuer?: string;

  @ApiPropertyOptional({
    description:
      'A line the buyer reads on the page and in their wallet where the network carries one (Stellar, Solana).',
    example: 'Orden 1234',
    maxLength: CHECKOUT_DESCRIPTION_MAX,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(CHECKOUT_DESCRIPTION_MAX)
  @Matches(SINGLE_LINE_RE, { message: 'description must be one line' })
  description?: string;

  @ApiPropertyOptional({
    description:
      'Your own id for the purchase (an order id), echoed in the session and its webhooks. Never shown to the buyer.',
    example: 'order_1234',
    maxLength: CHECKOUT_REFERENCE_MAX,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(CHECKOUT_REFERENCE_MAX)
  @Matches(SINGLE_LINE_RE, { message: 'reference must be one line' })
  reference?: string;

  @ApiPropertyOptional({
    description: 'Where the page sends the buyer once paid (https).',
    example: 'https://shop.example.com/orders/1234/paid',
  })
  @IsOptional()
  @IsString()
  @MaxLength(CHECKOUT_URL_MAX)
  @IsUrl(URL_OPTIONS, { message: 'successUrl must be an https URL' })
  successUrl?: string;

  @ApiPropertyOptional({
    description: 'Where the page sends a buyer who gives up (https).',
    example: 'https://shop.example.com/cart',
  })
  @IsOptional()
  @IsString()
  @MaxLength(CHECKOUT_URL_MAX)
  @IsUrl(URL_OPTIONS, { message: 'cancelUrl must be an https URL' })
  cancelUrl?: string;

  @ApiPropertyOptional({
    description:
      'How long the session can be paid, in minutes. Never past its payment intent’s own lifetime, which is also the default.',
    minimum: CHECKOUT_SESSION_MIN_MINUTES,
    maximum: CHECKOUT_SESSION_MAX_MINUTES,
    example: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(CHECKOUT_SESSION_MIN_MINUTES)
  @Max(CHECKOUT_SESSION_MAX_MINUTES)
  expiresInMinutes?: number;

  @ApiPropertyOptional({
    description:
      'The price in local money, for the methods that charge it: with it, a buyer can also pay from a local wallet account into your own account there, once you connected it (`POST /v1/checkout/local-wallet/connect`). Your own figure, never converted. Give it with `localCurrency`.',
    example: '25500.00',
  })
  @IsOptional()
  @IsString()
  @Matches(LOCAL_AMOUNT_RE, {
    message:
      'localAmount must be a positive decimal with at most 10 integer digits and 2 decimals',
  })
  localAmount?: string;

  @ApiPropertyOptional({
    enum: CHECKOUT_LOCAL_CURRENCIES,
    description:
      'The currency of `localAmount` (ISO 4217). The local wallet method is offered only when it is the currency of your connected account.',
    example: 'ARS',
  })
  @IsOptional()
  @IsIn(CHECKOUT_LOCAL_CURRENCIES)
  localCurrency?: CheckoutLocalCurrency;
}

export class CheckoutSessionParamsDto {
  @ApiProperty({
    example: '0b6f3c2e-8a41-4d7e-9c55-2f1e7a9d4b10',
    description: 'Cosmos Pay id of the checkout session (a uuid).',
  })
  @IsString()
  @MaxLength(64)
  id!: string;
}
