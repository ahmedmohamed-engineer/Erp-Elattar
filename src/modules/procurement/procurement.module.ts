import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { CatalogModule } from '../catalog/catalog.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PartiesModule } from '../parties/parties.module';
import { ProcurementController } from './controllers/procurement.controller';
import { ProcurementRepository } from './repositories/procurement.repository';
import { ProcurementService } from './services/procurement.service';

@Module({
  imports: [DatabaseModule, TransactionsModule, CatalogModule, InventoryModule, PartiesModule],
  controllers: [ProcurementController],
  providers: [ProcurementService, ProcurementRepository],
  exports: [ProcurementService],
})
export class ProcurementModule {}
