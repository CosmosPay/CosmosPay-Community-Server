import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * A USDC transfer's transaction, signed, and the token the create route
 * handed out with it: the token is what shows this service built it.
 */
@ApiSchema({
  description:
    "A USDC transfer's transaction, signed, to relay to Stellar mainnet, with " +
    'the `submitToken` the create response carried for it.',
})
export class SubmitCctpTransferDto {
  @ApiProperty({
    description: 'The signed transaction envelope (base64 XDR).',
    example: 'AAAAAgAAAABx…(signed base64 XDR)…AAAAAAAAAAA=',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(100_000)
  xdr!: string;

  @ApiProperty({
    description:
      'The `submitToken` of the create response that built this transaction.',
    example: 'q9V3vYb1oV8m8b7J0uY0p8u9Z2nq3o2b2kD1V4m3pQw',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  submitToken!: string;
}
