import { Module } from '@nestjs/common';
import { IdempotencyGuard } from './idempotency.guard';
import { IdempotencyService } from './idempotency.service';

@Module({
  providers: [IdempotencyGuard, IdempotencyService],
  exports: [IdempotencyGuard, IdempotencyService],
})
export class IdempotencyModule {}
