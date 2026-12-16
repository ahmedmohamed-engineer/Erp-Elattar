import { Decimal, DecimalMath } from './decimal.math';

describe('DecimalMath', () => {
  it('avoids floating-point drift when adding decimals', () => {
    expect(DecimalMath.add('0.1', '0.2').toString()).toBe('0.3');
  });

  it('multiplies and rounds half-up to the configured scale', () => {
    const total = DecimalMath.mul('12.345', '3');
    expect(DecimalMath.toScaledString(total, 2)).toBe('37.04');
  });

  it('rejects division by zero', () => {
    expect(() => DecimalMath.div(new Decimal(10), new Decimal(0))).toThrow(RangeError);
  });

  it('compares values exactly', () => {
    expect(DecimalMath.compare('10.000000', '10')).toBe(0);
    expect(DecimalMath.isNegative('-0.000001')).toBe(true);
  });
});
