import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';
import { ActorContextService } from '../auth/actor-context.service';
import { OperationalMetricsService } from '../observability/operational-metrics.service';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from './transaction-runner';
import {
  isTransientTransactionError,
  MAX_TRANSACTION_ATTEMPTS,
  transactionRetryDelayMs,
} from './transaction-retry';

@Injectable()
export class PostgresTransactionRunner implements TransactionRunner {
  private readonly activeTransaction = new AsyncLocalStorage<TransactionContext>();

  constructor(
    private readonly databaseService: DatabaseService,
    @Optional() private readonly actorContextService?: ActorContextService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly metricsService?: OperationalMetricsService,
  ) {}

  async run<T>(
    work: (tx: TransactionContext) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const active = this.activeTransaction.getStore();
    if (active !== undefined) {
      return work(active);
    }

    const actorId = options.actorId ?? this.actorContextService?.getActorId();
    const allowActorFallback = this.configService?.get<string>('nodeEnv') !== 'production';

    for (let attempt = 1; ; attempt += 1) {
      this.metricsService?.recordTransactionAttempt();
      try {
        return await this.databaseService.withTransaction(async (client: PoolClient) => {
          const context: TransactionContext = {
            id: 'tx-' + Math.random().toString(36).substring(2, 9),
            client,
            actorId,
            allowActorFallback,
          };
          return this.activeTransaction.run(context, () => work(context));
        }, options);
      } catch (error) {
        const transient = isTransientTransactionError(error);
        if (attempt >= MAX_TRANSACTION_ATTEMPTS || !transient) {
          if (transient) {
            this.metricsService?.recordTransactionExhausted();
          }
          throw error;
        }
        const delayMs = transactionRetryDelayMs(attempt);
        this.metricsService?.recordTransactionRetry(attempt, delayMs);
        await sleep(delayMs);
      }
    }
  }
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export const TransactionRunnerProvider = {
  provide: TRANSACTION_RUNNER,
  useExisting: PostgresTransactionRunner,
};
