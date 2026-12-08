import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { CCTP_CHAIN_IDS, type CctpChainId } from '@/cctp/cctp.constants';
import { IsDecimalAmount } from '@/common/validators/is-decimal-amount.validator';
import { IsStellarAddress } from '@/common/validators/is-stellar-address.validator';
import {
  RouteAfterDto,
  RouteAfterField,
} from '@/route-legs/dto/route-after.dto';

/**
 * A USDC transfer from Stellar: the holder, the destination network, the
 * recipient there and the amount. The service builds the one Soroban
 * transaction the holder signs and never holds a key.
 */
@ApiSchema({
  description:
    'A USDC transfer from Stellar: the holder, the destination network, the ' +
    'recipient there and the amount. The service builds the one Soroban ' +
    'transaction the holder signs and never holds a key.',
})
export class CreateCctpTransferDto {
  @ApiProperty({
    example: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    description:
      'The Stellar account that holds the USDC, signs the transaction and pays ' +
      'its network fee in XLM.',
  })
  @IsStellarAddress()
  source!: string;

  @ApiProperty({
    enum: CCTP_CHAIN_IDS,
    example: 'base',
    description:
      'The destination network (`GET /v1/cctp/routes`). Native USDC arrives there.',
  })
  @IsIn(CCTP_CHAIN_IDS)
  to!: CctpChainId;

  @ApiProperty({
    example: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    description:
      'The address credited on the destination: an EVM address (0x + 40 hex; ' +
      'a mixed-case one must carry a valid EIP-55 checksum), or a Solana wallet ' +
      'address, whose USDC token account receives it.',
  })
  @IsString()
  @MaxLength(64)
  recipient!: string;

  @ApiProperty({
    example: '25',
    description:
      'USDC the holder pays, decimal with up to 7 places, commission included. ' +
      'The bridge carries 6: a 7th decimal is dust that stays in the account.',
  })
  @IsString()
  @IsDecimalAmount()
  amount!: string;

  @ApiPropertyOptional({
    example: '0.07',
    description:
      'The highest bridge fee (`maxFee` of a quote) the caller accepts. When the ' +
      'price has risen above it, nothing is built: `quote_expired`, quote again.',
  })
  @IsOptional()
  @IsString()
  @IsDecimalAmount()
  maxFee?: string;

  @RouteAfterField(
    'A `swap` into USDC that credited `source`, finished within the last 30 ' +
      'minutes, for at least `amount`.',
  )
  routeAfter?: RouteAfterDto;
}
