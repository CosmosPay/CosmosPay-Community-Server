/**
 * UTC days and the periods the summaries cover, as plain `YYYY-MM-DD` strings:
 * what `platform_metric_daily.day` (a `date`) stores and the summary routes take.
 * Pure, so the period arithmetic is pinned without a clock or a database.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const YEAR_RE = /^(\d{4})$/;

/** The UTC day `date` falls on. */
export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Midnight UTC opening `day`. */
export function dayStart(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** Whether `text` is a real calendar day (`2026-02-30` is not). */
export function isDay(text: string): boolean {
  if (!DAY_RE.test(text)) return false;
  const date = dayStart(text);
  return !Number.isNaN(date.getTime()) && dayOf(date) === text;
}

/** `day` moved by `n` days (negative goes back). */
export function addDays(day: string, n: number): string {
  return dayOf(new Date(dayStart(day).getTime() + n * DAY_MS));
}

/** Days from `from` to `to`, both included; 0 when `to` is before `from`. */
export function dayCount(from: string, to: string): number {
  const span = (dayStart(to).getTime() - dayStart(from).getTime()) / DAY_MS;
  return span < 0 ? 0 : Math.round(span) + 1;
}

/** Every day from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** The later of two days (ISO days compare as strings). */
export function laterDay(a: string, b: string): string {
  return a >= b ? a : b;
}

/** The earlier of two days. */
export function earlierDay(a: string, b: string): string {
  return a <= b ? a : b;
}

/** A calendar month (`2026-11`) or year (`2026`) and the days it spans. */
export interface MetricPeriod {
  period: string;
  kind: 'month' | 'year';
  from: string;
  to: string;
}

/** The period `text` names, or null when it is neither `YYYY-MM` nor `YYYY`. */
export function parsePeriod(text: string): MetricPeriod | null {
  const month = MONTH_RE.exec(text);
  if (month) return monthPeriod(Number(month[1]), Number(month[2]));
  const year = YEAR_RE.exec(text);
  if (year) return yearPeriod(Number(year[1]));
  return null;
}

function monthPeriod(year: number, month: number): MetricPeriod {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const last = new Date(Date.UTC(year, month, 0));
  return {
    period: dayOf(first).slice(0, 7),
    kind: 'month',
    from: dayOf(first),
    to: dayOf(last),
  };
}

function yearPeriod(year: number): MetricPeriod {
  return {
    period: String(year).padStart(4, '0'),
    kind: 'year',
    from: `${String(year).padStart(4, '0')}-01-01`,
    to: `${String(year).padStart(4, '0')}-12-31`,
  };
}

/** The month or year just before `p`. */
export function previousPeriod(p: MetricPeriod): MetricPeriod {
  const year = Number(p.from.slice(0, 4));
  if (p.kind === 'year') return yearPeriod(year - 1);
  const month = Number(p.from.slice(5, 7));
  return month === 1 ? monthPeriod(year - 1, 12) : monthPeriod(year, month - 1);
}

/**
 * Every month and year that started on or after `startDay` and ended before
 * `today`: the periods a summary can be frozen for. Months first, oldest first.
 */
export function closedPeriods(startDay: string, today: string): MetricPeriod[] {
  const out: MetricPeriod[] = [];
  let month = parsePeriod(startDay.slice(0, 7));
  while (month && month.to < today) {
    if (month.from >= startDay) out.push(month);
    month = parsePeriod(addDays(month.to, 1).slice(0, 7));
  }
  let year = parsePeriod(startDay.slice(0, 4));
  while (year && year.to < today) {
    if (year.from >= startDay) out.push(year);
    year = parsePeriod(addDays(year.to, 1).slice(0, 4));
  }
  return out;
}
