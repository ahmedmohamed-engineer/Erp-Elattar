import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { DatabaseModule } from '../../database/database.module';
import { AuditModule } from '../audit/audit.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PartiesModule } from '../parties/parties.module';
import { TreasuryModule } from '../treasury/treasury.module';
import { OpeningBalancesController } from './controllers/opening-balances.controller';
import { OpeningBalancesRepository } from './repositories/opening-balances.repository';
import { OpeningBalancesService } from './services/opening-balances.service';

@Module({
  imports: [
    DatabaseModule,
    TransactionsModule,
    IdempotencyModule,
    AuditModule,
    InventoryModule,
    PartiesModule,
    TreasuryModule,
  ],
  controllers: [OpeningBalancesController],
  providers: [OpeningBalancesService, OpeningBalancesRepository],
  exports: [OpeningBalancesService],
})
export class OpeningBalancesModule {}
