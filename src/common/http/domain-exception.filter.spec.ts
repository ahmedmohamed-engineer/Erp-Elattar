import type { ArgumentsHost } from '@nestjs/common';
import { HttpStatus } from '@nestjs/common';
import {
  ConcurrentModificationException,
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  ImmutableDocumentException,
  InsufficientBalanceException,
  InsufficientStockException,
  InvalidReferenceException,
  ReconciliationException,
  UomConversionException,
} from '../exceptions/domain-exceptions';
import { DomainException } from '../exceptions/domain.exception';
import { DomainExceptionFilter, httpStatusForDomainException } from './domain-exception.filter';
import type { ApiResponse } from './api-response';

interface FilterResponse {
  status: jest.Mock;
  json: jest.Mock<void, [ApiResponse<never>]>;
}

function createHost(): { host: ArgumentsHost; response: FilterResponse } {
  const response: FilterResponse = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn<void, [ApiResponse<never>]>(),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

describe('DomainExceptionFilter', () => {
  const filter = new DomainExceptionFilter();

  const cases: Array<[DomainException, HttpStatus]> = [
    [new EntityNotFoundException('Item', 'item-1'), HttpStatus.NOT_FOUND],
    [new DuplicateResourceException('Item', 'items_sku_key', 'SKU-1'), HttpStatus.CONFLICT],
    [new ImmutableDocumentException(), HttpStatus.CONFLICT],
    [new ConcurrentModificationException(), HttpStatus.CONFLICT],
    [new ReconciliationException(), HttpStatus.CONFLICT],
    [new DomainValidationException('invalid'), HttpStatus.UNPROCESSABLE_ENTITY],
    [new InsufficientStockException('1.000000', '2.000000'), HttpStatus.UNPROCESSABLE_ENTITY],
    [new InsufficientBalanceException(), HttpStatus.UNPROCESSABLE_ENTITY],
    [new InvalidReferenceException(), HttpStatus.UNPROCESSABLE_ENTITY],
    [new UomConversionException(), HttpStatus.UNPROCESSABLE_ENTITY],
  ];

  it.each(cases)('maps %s to the expected status', (exception, expectedStatus) => {
    expect(httpStatusForDomainException(exception)).toBe(expectedStatus);
  });

  it.each(cases)('renders the ApiResponse error envelope for %s', (exception, expectedStatus) => {
    const { host, response } = createHost();

    filter.catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(expectedStatus);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, data: null }),
    );

    const body = response.json.mock.calls[0]?.[0];
    expect(body?.error).toEqual({
      code: exception.code,
      message: exception.message,
      details: exception.context,
    });
  });

  it('falls back to 400 for a base domain exception', () => {
    class CustomDomainException extends DomainException {
      constructor() {
        super('custom failure', 'CUSTOM_ERROR', { hint: 'x' });
      }
    }
    const exception = new CustomDomainException();

    expect(httpStatusForDomainException(exception)).toBe(HttpStatus.BAD_REQUEST);
  });
});
