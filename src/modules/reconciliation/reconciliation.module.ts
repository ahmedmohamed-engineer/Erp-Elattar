import { Module } from '@nestjs/common';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { InventoryModule } from '../inventory/inventory.module';
import { OpeningBalancesModule } from '../opening-balances/opening-balances.module';
import { PartiesModule } from '../parties/parties.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { SalesModule } from '../sales/sales.module';
import { TreasuryModule } from '../treasury/treasury.module';
import { ReconciliationController } from './controllers/reconciliation.controller';
import { ReconciliationService } from './services/reconciliation.service';

@Module({
  imports: [
    TransactionsModule,
    InventoryModule,
    TreasuryModule,
    SalesModule,
    ProcurementModule,
    PartiesModule,
    OpeningBalancesModule,
  ],
  controllers: [ReconciliationController],
  providers: [ReconciliationService],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
