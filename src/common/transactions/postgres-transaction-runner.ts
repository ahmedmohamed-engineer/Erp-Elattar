import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';
import { ActorContextService } from '../auth/actor-context.service';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from './transaction-runner';

@Injectable()
export class PostgresTransactionRunner implements TransactionRunner {
  private readonly activeTransaction = new AsyncLocalStorage<TransactionContext>();

  constructor(
    private readonly databaseService: DatabaseService,
    @Optional() private readonly actorContextService?: ActorContextService,
    @Optional() private readonly configService?: ConfigService,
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
    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const context: TransactionContext = {
        id: 'tx-' + Math.random().toString(36).substring(2, 9),
        client,
        actorId,
        allowActorFallback,
      };
      return this.activeTransaction.run(context, () => work(context));
    }, options);
  }
}

export const TransactionRunnerProvider = {
  provide: TRANSACTION_RUNNER,
  useClass: PostgresTransactionRunner,
};
