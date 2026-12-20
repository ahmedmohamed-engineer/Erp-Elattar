import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { CatalogModule } from '../catalog/catalog.module';
import { InventoryModule } from '../inventory/inventory.module';
import { AuditModule } from '../audit/audit.module';
import { PartiesModule } from '../parties/parties.module';
import { SalesController } from './controllers/sales.controller';
import { SalesRepository } from './repositories/sales.repository';
import { SalesService } from './services/sales.service';

@Module({
  imports: [
    DatabaseModule,
    TransactionsModule,
    IdempotencyModule,
    CatalogModule,
    AuditModule,
    InventoryModule,
    PartiesModule,
  ],
  controllers: [SalesController],
  providers: [SalesService, SalesRepository],
  exports: [SalesService],
})
export class SalesModule {}
