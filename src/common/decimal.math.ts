import Decimal from 'decimal.js';

export type DecimalInput = Decimal.Value;

Decimal.set({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -21,
  toExpPos: 21,
});

export class DecimalMath {
  static of(value: DecimalInput): Decimal {
    return new Decimal(value);
  }

  static add(...values: DecimalInput[]): Decimal {
    return values.reduce<Decimal>((total, value) => total.plus(value), new Decimal(0));
  }

  static sub(minuend: DecimalInput, subtrahend: DecimalInput): Decimal {
    return new Decimal(minuend).minus(subtrahend);
  }

  static mul(...values: DecimalInput[]): Decimal {
    return values.reduce<Decimal>((total, value) => total.times(value), new Decimal(1));
  }

  static div(dividend: DecimalInput, divisor: DecimalInput): Decimal {
    const denominator = new Decimal(divisor);
    if (denominator.isZero()) {
      throw new RangeError('Cannot divide by zero');
    }
    return new Decimal(dividend).dividedBy(denominator);
  }

  static round(
    value: DecimalInput,
    scale: number,
    rounding: Decimal.Rounding = Decimal.ROUND_HALF_UP,
  ): Decimal {
    return new Decimal(value).toDecimalPlaces(scale, rounding);
  }

  static toScaledString(value: DecimalInput, scale: number): string {
    return this.round(value, scale).toFixed(scale);
  }

  static compare(left: DecimalInput, right: DecimalInput): -1 | 0 | 1 {
    const result = new Decimal(left).comparedTo(right);
    if (result < 0) return -1;
    if (result > 0) return 1;
    return 0;
  }

  static equals(left: DecimalInput, right: DecimalInput): boolean {
    return new Decimal(left).equals(right);
  }

  static isZero(value: DecimalInput): boolean {
    return new Decimal(value).isZero();
  }

  static isNegative(value: DecimalInput): boolean {
    return new Decimal(value).isNegative();
  }

  static isPositive(value: DecimalInput): boolean {
    return new Decimal(value).isPositive();
  }

  static min(...values: DecimalInput[]): Decimal {
    return Decimal.min(...values.map((value) => new Decimal(value)));
  }

  static max(...values: DecimalInput[]): Decimal {
    return Decimal.max(...values.map((value) => new Decimal(value)));
  }

  static sum(values: readonly DecimalInput[]): Decimal {
    return values.reduce<Decimal>((total, value) => total.plus(value), new Decimal(0));
  }
}

export { Decimal };
