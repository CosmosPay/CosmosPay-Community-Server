import {
  IsBooleanString,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

/** A calendar month (`2026-11`) or year (`2026`). */
const PERIOD_RE = /^\d{4}(-(0[1-9]|1[0-2]))?$/;
/** A UTC day. */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A source or metric key as the sources write them. */
const KEY_RE = /^[a-z0-9_]{1,40}$/;

/** `GET /v1/admin/metrics/summary`. */
export class PlatformMetricsSummaryQueryDto {
  @IsString()
  @Matches(PERIOD_RE, { message: 'period must be YYYY-MM or YYYY' })
  period!: string;

  /** `true` computes a frozen period again instead of serving its snapshot. */
  @IsOptional()
  @IsBooleanString()
  live?: string;
}

/** `GET /v1/admin/metrics/daily`: one source's raw daily rows. */
export class PlatformMetricsDailyQueryDto {
  @IsString()
  @Matches(KEY_RE, { message: 'source must be a source key' })
  source!: string;

  @IsOptional()
  @IsString()
  @Matches(KEY_RE, { message: 'metric must be a metric key' })
  metric?: string;

  @IsString()
  @Matches(DAY_RE, { message: 'from must be YYYY-MM-DD' })
  from!: string;

  @IsString()
  @Matches(DAY_RE, { message: 'to must be YYYY-MM-DD' })
  to!: string;
}
