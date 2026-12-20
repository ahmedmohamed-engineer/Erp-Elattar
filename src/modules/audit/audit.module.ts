import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { AuditRepository } from './repositories/audit.repository';
import { AuditService } from './services/audit.service';

@Module({
  imports: [DatabaseModule],
  providers: [AuditService, AuditRepository],
  exports: [AuditService],
})
export class AuditModule {}
