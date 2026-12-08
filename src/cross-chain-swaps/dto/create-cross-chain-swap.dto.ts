import { ApiPropertyOptional, ApiSchema, OmitType } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { QuoteCrossChainSwapDto } from '@/cross-chain-swaps/dto/quote-cross-chain-swap.dto';
import {
  RouteAfterDto,
  RouteAfterField,
} from '@/route-legs/dto/route-after.dto';

@ApiSchema({
  description:
    'A cross-chain swap request: the quote fields plus an optional ' +
    'idempotency key. The answer carries a cross-chain deposit address to pay.',
})
// `routeLeg` prices a quote only: a create waives the commission only with
// `routeAfter`, checked.
export class CreateCrossChainSwapDto extends OmitType(QuoteCrossChainSwapDto, [
  'routeLeg',
] as const) {
  @ApiPropertyOptional({
    description:
      'Idempotency key. The Idempotency-Key header takes precedence over this field.',
    example: 'xswap-2026-10-02-001',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  idempotencyKey?: string;

  @RouteAfterField(
    'A `swap` into USDT0 on Stellar, finished within the last 30 minutes, ' +
      'continued by this swap of the USDT0 the bridge brings to one of its ' +
      'networks (`originChain`), for at most what that swap delivered.',
  )
  routeAfter?: RouteAfterDto;
}
