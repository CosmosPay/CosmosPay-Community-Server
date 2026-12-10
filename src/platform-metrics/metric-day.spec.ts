import {
  addDays,
  closedPeriods,
  dayCount,
  daysBetween,
  isDay,
  parsePeriod,
  previousPeriod,
} from '@/platform-metrics/metric-day';

describe('metric days and periods', () => {
  it('moves across month and year ends in UTC', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(dayCount('2026-01-01', '2026-12-31')).toBe(365);
    expect(dayCount('2026-01-02', '2026-01-01')).toBe(0);
    expect(daysBetween('2026-02-27', '2026-03-01')).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
    ]);
  });

  it('accepts only real calendar days', () => {
    expect(isDay('2026-02-28')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-2-1')).toBe(false);
  });

  it('parses a month and a year, and nothing else', () => {
    expect(parsePeriod('2026-02')).toEqual({
      period: '2026-02',
      kind: 'month',
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(parsePeriod('2026')).toEqual({
      period: '2026',
      kind: 'year',
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(parsePeriod('2026-13')).toBeNull();
    expect(parsePeriod('26')).toBeNull();
  });

  it('names the period before, across a year end', () => {
    expect(previousPeriod(parsePeriod('2026-01')!).period).toBe('2025-12');
    expect(previousPeriod(parsePeriod('2026-07')!).period).toBe('2026-06');
    expect(previousPeriod(parsePeriod('2026')!).period).toBe('2025');
  });

  it('lists the months and years closed before today', () => {
    const closed = closedPeriods('2026-01-01', '2027-01-01').map(
      (p) => p.period,
    );
    expect(closed).toHaveLength(13);
    expect(closed[0]).toBe('2026-01');
    expect(closed).toContain('2026-12');
    expect(closed[12]).toBe('2026');
    // December is still open on the 31st.
    expect(
      closedPeriods('2026-01-01', '2026-12-31').map((p) => p.period),
    ).not.toContain('2026-12');
  });
});
