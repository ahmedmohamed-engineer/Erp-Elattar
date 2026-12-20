import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import type { NewAuditLog } from '../audit.types';

@Injectable()
export class AuditRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async insert(input: NewAuditLog, client?: PoolClient): Promise<void> {
    const text = `INSERT INTO audit_logs (entity_type, entity_id, action, user_id, new_values)
                  VALUES ($1, $2, $3, $4, $5::jsonb)`;
    const values = [
      input.entityType,
      input.entityId,
      input.action,
      input.userId,
      JSON.stringify(input.newValues),
    ];
    if (client === undefined) {
      await this.databaseService.query(text, values);
    } else {
      await client.query(text, values);
    }
  }
}
