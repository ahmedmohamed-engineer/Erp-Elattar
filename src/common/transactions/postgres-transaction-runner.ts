import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from './transaction-runner';

@Injectable()
export class PostgresTransactionRunner implements TransactionRunner {
  constructor(private readonly databaseService: DatabaseService) {}

  async run<T>(
    work: (tx: TransactionContext) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const context: TransactionContext = {
        id: 'tx-' + Math.random().toString(36).substring(2, 9),
        client,
      };
      return work(context);
    }, options);
  }
}

export const TransactionRunnerProvider = {
  provide: TRANSACTION_RUNNER,
  useClass: PostgresTransactionRunner,
};
