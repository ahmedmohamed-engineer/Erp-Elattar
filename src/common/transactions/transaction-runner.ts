export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface TransactionOptions {
  isolationLevel?: IsolationLevel;
  readOnly?: boolean;
}

export interface TransactionContext {
  readonly id: string;
}

export interface TransactionRunner {
  run<T>(work: (tx: TransactionContext) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

export const TRANSACTION_RUNNER = Symbol('TRANSACTION_RUNNER');
