import { Module } from '@nestjs/common';
import { TransactionRunnerProvider } from './postgres-transaction-runner';
import { DatabaseModule } from '../../database/database.module';

@Module({
  imports: [DatabaseModule],
  providers: [TransactionRunnerProvider],
  exports: [TransactionRunnerProvider],
})
export class TransactionsModule {}
