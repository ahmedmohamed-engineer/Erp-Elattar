import { Module } from '@nestjs/common';
import {
  PostgresTransactionRunner,
  TransactionRunnerProvider,
} from './postgres-transaction-runner';
import { DatabaseModule } from '../../database/database.module';
import { ActorContextModule } from '../auth/actor-context.module';

@Module({
  imports: [DatabaseModule, ActorContextModule],
  providers: [PostgresTransactionRunner, TransactionRunnerProvider],
  exports: [PostgresTransactionRunner, TransactionRunnerProvider],
})
export class TransactionsModule {}
