/**
 * Decimal strings, exactly: the partner prices and amounts are decimal
 * strings, and an estimate shown to a person must not drift through binary
 * floating point. Pure; a value is a scaled `bigint`.
 */

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

interface Scaled {
  units: bigint;
  scale: number;
}

/** A non-negative decimal string (`"1234.5"`), or null when it is not one. */
export function parseDecimal(value: unknown): Scaled | null {
  const text =
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? String(value)
      : typeof value === 'string'
        ? value.trim()
        : '';
  const match = DECIMAL_RE.exec(text);
  if (!match) return null;
  const fraction = match[2] ?? '';
  return { units: BigInt(`${match[1]}${fraction}`), scale: fraction.length };
}

/** `value` as a decimal string, if it is one, normalized (no trailing zeros); else null. */
export function decimalString(value: unknown): string | null {
  const parsed = parseDecimal(value);
  return parsed ? format(parsed.units, parsed.scale) : null;
}

function format(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** Divides with the rounding asked, at `decimals` places. */
function divide(
  numerator: bigint,
  denominator: bigint,
  decimals: number,
  round: 'down' | 'up',
): string {
  const scaled = numerator * pow10(decimals);
  let quotient = scaled / denominator;
  if (round === 'up' && scaled % denominator !== 0n) quotient += 1n;
  return format(quotient, decimals);
}

/** `a × b`, at `decimals` places, rounded as asked; null when either is not a decimal. */
export function multiply(
  a: string,
  b: string,
  decimals: number,
  round: 'down' | 'up',
): string | null {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  if (!x || !y) return null;
  return divide(x.units * y.units, pow10(x.scale + y.scale), decimals, round);
}

/** `a ÷ b`, at `decimals` places, rounded as asked; null when either is not a decimal or `b` is zero. */
export function divideDecimals(
  a: string,
  b: string,
  decimals: number,
  round: 'down' | 'up',
): string | null {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  if (!x || !y || y.units === 0n) return null;
  return divide(
    x.units * pow10(y.scale),
    y.units * pow10(x.scale),
    decimals,
    round,
  );
}

/** `a + b`, exactly; null when either is not a decimal. */
export function addDecimals(a: string, b: string): string | null {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  if (!x || !y) return null;
  const scale = Math.max(x.scale, y.scale);
  return format(
    x.units * pow10(scale - x.scale) + y.units * pow10(scale - y.scale),
    scale,
  );
}

/** Whether a decimal string is greater than zero. */
export function isPositive(value: string): boolean {
  const parsed = parseDecimal(value);
  return parsed !== null && parsed.units > 0n;
}

/** The last `count` characters of an account identifier: what a row keeps of it. */
export function hintOf(value: string, count = 4): string {
  const compact = value.replace(/[\s-]/g, '');
  return compact.slice(-count);
}

/** The smaller of two decimal strings, normalized; the other when one is not a decimal, null when neither is. */
export function minDecimal(a: string | null, b: string | null): string | null {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  if (!x || !y) return decimalString(x ? a : b);
  const scale = Math.max(x.scale, y.scale);
  const left = x.units * pow10(scale - x.scale);
  const right = y.units * pow10(scale - y.scale);
  return format(left <= right ? left : right, scale);
}
