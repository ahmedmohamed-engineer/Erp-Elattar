import { DomainException, type DomainErrorContext } from './domain.exception';

export class InvalidQuantityException extends DomainException {
  constructor(message = 'Quantity must be greater than zero', context?: DomainErrorContext) {
    super(message, 'INVALID_QUANTITY', context);
  }
}

export class InsufficientStockException extends DomainException {
  constructor(
    readonly available: string,
    readonly requested: string,
    context?: DomainErrorContext,
  ) {
    super(
      `Insufficient stock: requested ${requested}, available ${available}`,
      'INSUFFICIENT_STOCK',
      { available, requested, ...context },
    );
  }
}

export class InsufficientBalanceException extends DomainException {
  constructor(message = 'Insufficient treasury balance', context?: DomainErrorContext) {
    super(message, 'INSUFFICIENT_BALANCE', context);
  }
}

export class UomConversionException extends DomainException {
  constructor(message = 'No valid unit-of-measure conversion found', context?: DomainErrorContext) {
    super(message, 'UOM_CONVERSION_ERROR', context);
  }
}

export class ImmutableDocumentException extends DomainException {
  constructor(
    message = 'Posted document is immutable; reverse it instead',
    context?: DomainErrorContext,
  ) {
    super(message, 'IMMUTABLE_DOCUMENT', context);
  }
}

export class UnbalancedTransactionException extends DomainException {
  constructor(context?: DomainErrorContext) {
    super('Transaction debits and credits are not balanced', 'UNBALANCED_TRANSACTION', context);
  }
}
