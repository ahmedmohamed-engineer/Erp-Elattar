import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { CatalogModule } from '../catalog/catalog.module';
import { InventoryModule } from '../inventory/inventory.module';
import { AuditModule } from '../audit/audit.module';
import { PartiesModule } from '../parties/parties.module';
import { ProcurementController } from './controllers/procurement.controller';
import { ProcurementRepository } from './repositories/procurement.repository';
import { ProcurementService } from './services/procurement.service';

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
  controllers: [ProcurementController],
  providers: [ProcurementService, ProcurementRepository],
  exports: [ProcurementService],
})
export class ProcurementModule {}
