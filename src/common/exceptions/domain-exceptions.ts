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

export class EntityNotFoundException extends DomainException {
  constructor(resource: string, id: string, context?: DomainErrorContext) {
    super(`${resource} not found: ${id}`, 'ENTITY_NOT_FOUND', { resource, id, ...context });
  }
}

export class DuplicateResourceException extends DomainException {
  constructor(resource: string, field: string, value: string, context?: DomainErrorContext) {
    super(`${resource} already exists with ${field} '${value}'`, 'DUPLICATE_RESOURCE', {
      resource,
      field,
      value,
      ...context,
    });
  }
}

export class InvalidReferenceException extends DomainException {
  constructor(message = 'Referenced resource does not exist', context?: DomainErrorContext) {
    super(message, 'INVALID_REFERENCE', context);
  }
}

export class DomainValidationException extends DomainException {
  constructor(message: string, context?: DomainErrorContext) {
    super(message, 'DOMAIN_VALIDATION_ERROR', context);
  }
}

export class ConcurrentModificationException extends DomainException {
  constructor(
    message = 'Concurrent modification detected; retry the operation',
    context?: DomainErrorContext,
  ) {
    super(message, 'CONCURRENT_MODIFICATION', context);
  }
}

export class ReconciliationException extends DomainException {
  constructor(message = 'Reconciliation failed', context?: DomainErrorContext) {
    super(message, 'RECONCILIATION_FAILED', context);
  }
}
