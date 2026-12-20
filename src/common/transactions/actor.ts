import { DomainValidationException } from '../exceptions/domain-exceptions';
import type { TransactionContext } from './transaction-runner';

export function resolveActorId(tx: TransactionContext | undefined, fallback?: string): string {
  const actorId = tx?.actorId ?? (tx?.allowActorFallback === false ? undefined : fallback);
  if (actorId === undefined || actorId.trim() === '') {
    throw new DomainValidationException('An authenticated actor is required', {
      field: 'createdBy',
    });
  }
  return actorId;
}
