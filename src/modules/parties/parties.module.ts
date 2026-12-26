import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { PartiesController } from './controllers/parties.controller';
import { PartiesRepository } from './repositories/parties.repository';
import { PartiesService } from './services/parties.service';

@Module({
  imports: [DatabaseModule, IdempotencyModule, TransactionsModule],
  controllers: [PartiesController],
  providers: [PartiesService, PartiesRepository],
  exports: [PartiesService],
})
export class PartiesModule {}
