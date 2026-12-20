import type { PoolClient } from 'pg';

export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface TransactionOptions {
  isolationLevel?: IsolationLevel;
  readOnly?: boolean;
  actorId?: string;
}

export interface TransactionContext {
  readonly id: string;
  readonly client: PoolClient;
  readonly actorId?: string;
  readonly allowActorFallback?: boolean;
}

export interface TransactionRunner {
  run<T>(work: (tx: TransactionContext) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

export const TRANSACTION_RUNNER = Symbol('TRANSACTION_RUNNER');
