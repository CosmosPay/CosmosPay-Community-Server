import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { CCTP_CHAIN_IDS, type CctpChainId } from '@/cctp/cctp.constants';
import { IsDecimalAmount } from '@/common/validators/is-decimal-amount.validator';
import { IsStellarAddress } from '@/common/validators/is-stellar-address.validator';
import { RouteLegFlag } from '@/route-legs/dto/route-after.dto';

/**
 * A USDC transfer quote: how much USDC to send from Stellar, and to which
 * network. Persists nothing; the bridge's fee table is asked.
 */
@ApiSchema({
  description:
    'A USDC transfer quote: how much USDC to send from Stellar, and to which ' +
    'network. The USDC bridge prices it; nothing is persisted.',
})
export class QuoteCctpDto {
  @ApiProperty({
    enum: CCTP_CHAIN_IDS,
    example: 'base',
    description:
      'The destination network (`GET /v1/cctp/routes`). Native USDC arrives there.',
  })
  @IsIn(CCTP_CHAIN_IDS)
  to!: CctpChainId;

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
    example: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    description:
      'The address credited on the destination. Only Solana prices it: when ' +
      'its USDC token account does not exist yet, the relayer opens it and the ' +
      'fee includes that (`recipientSetup`). Omitted, the account is assumed to exist.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  recipient?: string;

  @ApiPropertyOptional({
    example: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    description:
      'The account that would send it. Only the commission depends on it: the ' +
      'account the commission is paid to pays none.',
  })
  @IsOptional()
  @IsStellarAddress()
  source?: string;

  @RouteLegFlag()
  routeLeg?: boolean;
}
