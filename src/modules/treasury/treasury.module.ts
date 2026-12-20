import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { TransactionsModule } from '../../common/transactions/transactions.module';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';
import { AuditModule } from '../audit/audit.module';
import { PartiesModule } from '../parties/parties.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { SalesModule } from '../sales/sales.module';
import { TreasuryController } from './controllers/treasury.controller';
import { TreasuryRepository } from './repositories/treasury.repository';
import { TreasuryService } from './services/treasury.service';

@Module({
  imports: [
    DatabaseModule,
    TransactionsModule,
    IdempotencyModule,
    AuditModule,
    PartiesModule,
    ProcurementModule,
    SalesModule,
  ],
  controllers: [TreasuryController],
  providers: [TreasuryService, TreasuryRepository],
  exports: [TreasuryService],
})
export class TreasuryModule {}
