import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { DomainException } from '../exceptions/domain.exception';
import {
  ConcurrentModificationException,
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  ImmutableDocumentException,
  InsufficientBalanceException,
  InsufficientStockException,
  InvalidQuantityException,
  InvalidReferenceException,
  ReconciliationException,
  UnbalancedTransactionException,
  UomConversionException,
} from '../exceptions/domain-exceptions';
import { ApiResponseFactory, type ApiResponse } from './api-response';

export function httpStatusForDomainException(exception: DomainException): HttpStatus {
  if (exception instanceof EntityNotFoundException) {
    return HttpStatus.NOT_FOUND;
  }
  if (
    exception instanceof DuplicateResourceException ||
    exception instanceof ImmutableDocumentException ||
    exception instanceof ConcurrentModificationException ||
    exception instanceof ReconciliationException
  ) {
    return HttpStatus.CONFLICT;
  }
  if (
    exception instanceof InsufficientStockException ||
    exception instanceof InsufficientBalanceException ||
    exception instanceof InvalidReferenceException ||
    exception instanceof DomainValidationException ||
    exception instanceof UomConversionException ||
    exception instanceof InvalidQuantityException ||
    exception instanceof UnbalancedTransactionException
  ) {
    return HttpStatus.UNPROCESSABLE_ENTITY;
  }
  return HttpStatus.BAD_REQUEST;
}

@Catch(DomainException)
export class DomainExceptionFilter implements ExceptionFilter<DomainException> {
  catch(exception: DomainException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = httpStatusForDomainException(exception);
    const body: ApiResponse<never> = ApiResponseFactory.error(
      exception.code,
      exception.message,
      exception.context,
    );
    response.status(status).json(body);
  }
}
