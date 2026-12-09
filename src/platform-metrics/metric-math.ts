import type { MetricPoint } from '@/platform-metrics/platform-metric-sources';

/** The scale of `platform_metric_daily.value` (`numeric(38, 10)`). */
export const METRIC_VALUE_SCALE = 10;

const SCALE = 10n ** BigInt(METRIC_VALUE_SCALE);
const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

/**
 * A figure as an integer of 10^-10 units, so sums are exact: amounts arrive as
 * decimal strings from SQL (`SUM(...)::text`) and must not lose a stroop to a
 * float. Anything that is not a plain decimal counts as 0. Digits past the
 * column's scale are cut, as the column would.
 */
export function toScaled(value: number | string): bigint {
  const text = typeof value === 'number' ? numberText(value) : value.trim();
  if (!DECIMAL_RE.test(text)) return 0n;
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const scaled =
    BigInt(whole) * SCALE +
    BigInt(
      (fraction + '0'.repeat(METRIC_VALUE_SCALE)).slice(0, METRIC_VALUE_SCALE),
    );
  return negative ? -scaled : scaled;
}

/** A scaled figure back to the shortest decimal string. */
export function fromScaled(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / SCALE;
  const fraction = (abs % SCALE)
    .toString()
    .padStart(METRIC_VALUE_SCALE, '0')
    .replace(/0+$/, '');
  const body = fraction ? `${whole}.${fraction}` : whole.toString();
  return negative && body !== '0' ? `-${body}` : body;
}

/** `a + b`, exactly. */
export function addValues(a: number | string, b: number | string): string {
  return fromScaled(toScaled(a) + toScaled(b));
}

/** A number as a plain decimal (never `1e-7`), cut at the column's scale. */
function numberText(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return value.toFixed(METRIC_VALUE_SCALE);
}

/**
 * Sums points that share a day, metric and dimension. A multi-row upsert may
 * not touch one row twice, and a source that folds several values into one
 * dimension (`other`) means exactly their sum.
 */
export function mergePoints(points: readonly MetricPoint[]): MetricPoint[] {
  const merged = new Map<string, MetricPoint>();
  for (const point of points) {
    const key = `${point.day}\u0000${point.metric}\u0000${point.dimension}`;
    const seen = merged.get(key);
    merged.set(
      key,
      seen
        ? { ...seen, value: addValues(seen.value, point.value) }
        : { ...point, value: fromScaled(toScaled(point.value)) },
    );
  }
  return [...merged.values()];
}

/** A USD figure computed in floating point, kept to the micro-dollar. */
export function usdValue(usd: number): string {
  return Number.isFinite(usd) ? fromScaled(toScaled(usd.toFixed(6))) : '0';
}
