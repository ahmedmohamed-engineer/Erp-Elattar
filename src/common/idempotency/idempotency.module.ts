import { Module } from '@nestjs/common';
import { TransactionsModule } from '../transactions/transactions.module';
import { IdempotencyGuard } from './idempotency.guard';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { IdempotencyService } from './idempotency.service';

@Module({
  imports: [TransactionsModule],
  providers: [IdempotencyGuard, IdempotencyService, IdempotencyInterceptor],
  exports: [IdempotencyGuard, IdempotencyService, IdempotencyInterceptor],
})
export class IdempotencyModule {}
