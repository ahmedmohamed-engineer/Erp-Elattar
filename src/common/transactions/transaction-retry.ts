import { ConcurrentModificationException } from '../exceptions/domain-exceptions';

export const MAX_TRANSACTION_ATTEMPTS = 3;
export const TRANSACTION_RETRY_BASE_DELAY_MS = 25;

const TRANSIENT_SQL_STATES = new Set(['40001', '40P01']);

export function isTransientTransactionError(error: unknown): boolean {
  if (error instanceof ConcurrentModificationException) {
    const sqlState = error.context.sqlState;
    return typeof sqlState === 'string' && TRANSIENT_SQL_STATES.has(sqlState);
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && TRANSIENT_SQL_STATES.has(code);
  }
  return false;
}

export function transactionRetryDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const exponential = TRANSACTION_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1);
  return Math.round(exponential * (0.5 + random() * 0.5));
}
