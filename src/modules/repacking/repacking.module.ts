import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CatalogModule } from '../catalog/catalog.module';
import { InventoryModule } from '../inventory/inventory.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { RepackingController } from './controllers/repacking.controller';
import { RepackOrderRepository } from './repositories/repack-order.repository';
import { RepackingService } from './services/repacking.service';

@Module({
  imports: [TransactionsModule, IdempotencyModule, CatalogModule, AuditModule, InventoryModule],
  controllers: [RepackingController],
  providers: [RepackingService, RepackOrderRepository],
  exports: [RepackingService],
})
export class RepackingModule {}
