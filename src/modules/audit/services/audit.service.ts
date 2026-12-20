import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuditRepository } from '../repositories/audit.repository';
import type { NewAuditLog } from '../audit.types';

@Injectable()
export class AuditService {
  constructor(private readonly auditRepository: AuditRepository) {}

  async record(input: NewAuditLog, client: PoolClient): Promise<void> {
    await this.auditRepository.insert(input, client);
  }
}
