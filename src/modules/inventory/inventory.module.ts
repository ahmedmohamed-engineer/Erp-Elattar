import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { AuditModule } from '../audit/audit.module';
import { CatalogModule } from '../catalog/catalog.module';
import { InventoryController } from './controllers/inventory.controller';
import { StockTransferController } from './controllers/stock-transfer.controller';
import { InventoryRepository } from './repositories/inventory.repository';
import { StockTransferRepository } from './repositories/stock-transfer.repository';
import { InventoryService } from './services/inventory.service';
import { StockTransferService } from './services/stock-transfer.service';

@Module({
  imports: [DatabaseModule, TransactionsModule, IdempotencyModule, CatalogModule, AuditModule],
  controllers: [InventoryController, StockTransferController],
  providers: [InventoryService, InventoryRepository, StockTransferService, StockTransferRepository],
  exports: [InventoryService],
})
export class InventoryModule {}
