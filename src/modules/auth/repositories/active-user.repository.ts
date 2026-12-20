import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';

interface ActiveUserRow extends QueryResultRow {
  is_active: boolean;
}

@Injectable()
export class ActiveUserRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async isActive(userId: string): Promise<boolean> {
    const result = await this.databaseService.query<ActiveUserRow>(
      `SELECT is_active
         FROM users
        WHERE id::text = $1`,
      [userId],
    );
    return result.rows[0]?.is_active === true;
  }
}
