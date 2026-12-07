import {
  decimalString,
  divideDecimals,
  hintOf,
  isPositive,
  minDecimal,
  multiply,
  parseDecimal,
} from '@/native-plugins/manteca/local-decimal';

describe('local decimals', () => {
  it('reads decimal strings and finite non-negative numbers, nothing else', () => {
    expect(parseDecimal('1234.50')).toEqual({ units: 123450n, scale: 2 });
    expect(parseDecimal(12.5)).toEqual({ units: 125n, scale: 1 });
    for (const bad of [
      '-1',
      '1e5',
      '1.',
      '.5',
      '',
      ' ',
      'abc',
      null,
      NaN,
      -2,
    ]) {
      expect(parseDecimal(bad)).toBeNull();
    }
  });

  it('normalizes without trailing zeros', () => {
    expect(decimalString('15000.000')).toBe('15000');
    expect(decimalString('0.10')).toBe('0.1');
    expect(decimalString('007.5')).toBe('7.5');
    expect(decimalString('x')).toBeNull();
  });

  it('multiplies and divides exactly, rounding the way asked', () => {
    expect(multiply('12.3456', '1215.5', 2, 'down')).toBe('15006.07');
    expect(multiply('12.3456', '1215.5', 2, 'up')).toBe('15006.08');
    expect(multiply('0.1', '0.2', 6, 'down')).toBe('0.02');
    expect(divideDecimals('15000', '1215.5', 6, 'down')).toBe('12.3406');
    expect(divideDecimals('10', '3', 2, 'up')).toBe('3.34');
    expect(divideDecimals('10', '3', 2, 'down')).toBe('3.33');
    expect(divideDecimals('1', '0', 2, 'down')).toBeNull();
    expect(multiply('a', '1', 2, 'down')).toBeNull();
  });

  it('tells a positive amount', () => {
    expect(isPositive('0.000001')).toBe(true);
    expect(isPositive('0')).toBe(false);
    expect(isPositive('0.00')).toBe(false);
    expect(isPositive('nope')).toBe(false);
  });

  it('keeps the last characters of an account, ignoring separators', () => {
    expect(hintOf('0000003100010000000001')).toBe('0001');
    expect(hintOf('012-345-678 901')).toBe('8901');
    expect(hintOf('ana@example.com', 4)).toBe('.com');
  });

  it('takes the smaller of two amounts, exactly, and the one that is a decimal', () => {
    expect(minDecimal('50000.00', '49999.5')).toBe('49999.5');
    expect(minDecimal('10', '10.000')).toBe('10');
    expect(minDecimal('0', '12')).toBe('0');
    expect(minDecimal(null, '12.50')).toBe('12.5');
    expect(minDecimal('3', 'nope')).toBe('3');
    expect(minDecimal(null, null)).toBeNull();
  });
});
