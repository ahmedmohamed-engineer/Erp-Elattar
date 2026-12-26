import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';

export interface AuthorizationRecord {
  isActive: boolean;
  tokenVersion: number;
  roleCode: string;
  permissions: string[];
}

interface ActiveUserRow extends QueryResultRow {
  is_active: boolean;
  token_version: number;
  role_code: string;
  permissions: string[];
}

@Injectable()
export class ActiveUserRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findAuthorization(userId: string): Promise<AuthorizationRecord | null> {
    const result = await this.databaseService.query<ActiveUserRow>(
      `SELECT u.is_active, u.token_version, r.code AS role_code, r.permissions
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE u.id::text = $1`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      isActive: row.is_active,
      tokenVersion: row.token_version,
      roleCode: row.role_code,
      permissions: row.permissions,
    };
  }
}
