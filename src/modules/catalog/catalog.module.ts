import { Module } from '@nestjs/common';
import { CatalogController } from './controllers/catalog.controller';
import { CatalogService } from './services/catalog.service';
import { CatalogRepository } from './repositories/catalog.repository';
import { DatabaseModule } from '../../database/database.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';

@Module({
  imports: [DatabaseModule, IdempotencyModule, TransactionsModule],
  controllers: [CatalogController],
  providers: [CatalogService, CatalogRepository],
  exports: [CatalogService],
})
export class CatalogModule {}
