import { Module } from '@nestjs/common';
import { TransactionRunnerProvider } from './postgres-transaction-runner';
import { DatabaseModule } from '../../database/database.module';
import { ActorContextModule } from '../auth/actor-context.module';

@Module({
  imports: [DatabaseModule, ActorContextModule],
  providers: [TransactionRunnerProvider],
  exports: [TransactionRunnerProvider],
})
export class TransactionsModule {}
