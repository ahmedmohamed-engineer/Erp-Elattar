import { DecimalMath } from '../decimal.math';
import { UomConversionException, InvalidQuantityException } from '../exceptions/domain-exceptions';

export class UomConversionService {
  /**
   * Converts a quantity from a source unit to a target unit.
   * Both quantities MUST be related to the same base UOM.
   *
   * @param qty - Quantity to convert
   * @param factor - Conversion factor (source / target or target / source)
   * @param direction - 'TO_BASE' or 'FROM_BASE'
   */
  static convert(qty: string, factor: string, direction: 'TO_BASE' | 'FROM_BASE'): string {
    const f = DecimalMath.of(factor);
    if (f.isNegative() || f.isZero()) {
      throw new UomConversionException('Conversion factor must be positive');
    }

    const q = DecimalMath.of(qty);
    if (q.isNegative()) {
      throw new InvalidQuantityException('Quantity must be non-negative');
    }

    if (direction === 'TO_BASE') {
      return DecimalMath.mul(q, f).toString();
    } else {
      return DecimalMath.div(q, f).toString();
    }
  }
}
