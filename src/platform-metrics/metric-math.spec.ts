import {
  addValues,
  fromScaled,
  mergePoints,
  toScaled,
  usdValue,
} from '@/platform-metrics/metric-math';

describe('metric math', () => {
  it('adds decimal amounts exactly, to the stroop and beyond', () => {
    expect(addValues('0.1', '0.2')).toBe('0.3');
    expect(addValues('12345678901234.1234567', '0.0000001')).toBe(
      '12345678901234.1234568',
    );
    expect(addValues(3, '4.5')).toBe('7.5');
  });

  it('round-trips through the scaled integer and drops what is not a decimal', () => {
    expect(fromScaled(toScaled('100.5000000'))).toBe('100.5');
    expect(fromScaled(toScaled('-2.25'))).toBe('-2.25');
    expect(toScaled('1e5')).toBe(0n);
    expect(toScaled('abc')).toBe(0n);
    expect(fromScaled(toScaled(1e-7))).toBe('0.0000001');
  });

  it('merges points that share a day, metric and dimension', () => {
    const merged = mergePoints([
      { day: '2026-01-01', metric: 'events', dimension: 'other', value: 2 },
      { day: '2026-01-01', metric: 'events', dimension: 'other', value: 3 },
      { day: '2026-01-02', metric: 'events', dimension: 'other', value: 1 },
    ]);
    expect(merged).toEqual([
      { day: '2026-01-01', metric: 'events', dimension: 'other', value: '5' },
      { day: '2026-01-02', metric: 'events', dimension: 'other', value: '1' },
    ]);
  });

  it('keeps USD to the micro-dollar', () => {
    expect(usdValue(1.23456789)).toBe('1.234568');
    expect(usdValue(Number.NaN)).toBe('0');
  });
});
