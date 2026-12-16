import { UomConversionService } from './uom-conversion.service';
import { UomConversionException, InvalidQuantityException } from '../exceptions/domain-exceptions';

describe('UomConversionService', () => {
  it('should convert TO_BASE correctly', () => {
    // 2 kg to grams (factor 1000) = 2000
    const result = UomConversionService.convert('2', '1000', 'TO_BASE');
    expect(result).toBe('2000');
  });

  it('should convert FROM_BASE correctly', () => {
    // 2000 grams to kg (factor 1000) = 2
    const result = UomConversionService.convert('2000', '1000', 'FROM_BASE');
    expect(result).toBe('2');
  });

  it('should throw UomConversionException for non-positive factor', () => {
    expect(() => {
      UomConversionService.convert('2', '0', 'TO_BASE');
    }).toThrow(UomConversionException);

    expect(() => {
      UomConversionService.convert('2', '-1', 'TO_BASE');
    }).toThrow(UomConversionException);
  });

  it('should throw InvalidQuantityException for negative quantity', () => {
    expect(() => {
      UomConversionService.convert('-1', '1000', 'TO_BASE');
    }).toThrow(InvalidQuantityException);
  });
});
