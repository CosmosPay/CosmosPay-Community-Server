import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  ROUTE_ANCHOR_KINDS,
  type RouteAnchorKind,
} from '@/route-legs/route-legs.constants';

/** The earlier leg of the same route, which paid the plan commission. */
@ApiSchema({
  description:
    'The earlier leg of the same route, which paid the plan commission: a ' +
    'Stellar swap, or the cross-chain swap the USDT0 bridge pays.',
})
export class RouteAfterDto {
  @ApiProperty({
    enum: ROUTE_ANCHOR_KINDS,
    example: 'swap',
    description:
      '`swap`: a Stellar swap (`POST /v1/swaps`), on every route that takes ' +
      '`routeAfter`. `cross-chain-swap`: a cross-chain swap ' +
      '(`POST /v1/cross-chain-swaps`) whose deposit address this transfer ' +
      'pays, on USDT0 transfers only (elsewhere `route_leg_refused`).',
  })
  @IsIn(ROUTE_ANCHOR_KINDS)
  kind!: RouteAnchorKind;

  @ApiProperty({
    example: 'cmd8x2k4p0001s60k9f3q7w2z',
    description: 'Its id, as its create answered it.',
  })
  @IsString()
  @Length(1, 64)
  id!: string;

  @ApiPropertyOptional({
    example: 'q6qkN3vV8m0X0eYJcZ5rVnq1M3j4WlA2f9yWkJ7T0bU',
    description:
      'With the shared public key: its `publicToken`, which the create ' +
      'answered. Other keys never send it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  recordToken?: string;
}

/**
 * `routeLeg` on a quote: the price of a later leg of a chained route, whose
 * commission an earlier leg pays. A quote moves nothing, so nothing is checked.
 */
export function RouteLegFlag(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      example: true,
      description:
        'Price this as a later leg of a chained route, whose commission an ' +
        'earlier leg pays: no commission. Only a price: the leg itself charges ' +
        'none only when created with `routeAfter` naming that leg.',
    }),
    IsOptional(),
    IsBoolean(),
  );
}

/** `routeAfter` on a create: the leg that paid the route's commission (`continues`: which ones qualify). */
export function RouteAfterField(continues: string): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: () => RouteAfterDto,
      description:
        'The earlier leg of the same route, which paid the plan commission: ' +
        `this one then charges none. ${continues} Anything else is ` +
        '`route_leg_refused`, never charged instead, and each leg is continued ' +
        'once.',
    }),
    IsOptional(),
    ValidateNested(),
    Type(() => RouteAfterDto),
  );
}
