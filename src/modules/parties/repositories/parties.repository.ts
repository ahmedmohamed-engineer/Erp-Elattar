import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import type { PartyRecord, PartyType } from '../parties.types';

interface PartyRow extends QueryResultRow {
  id: string;
  code: string;
  type: PartyType;
  name: string;
  phone: string | null;
  credit_limit: string | null;
  current_balance: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const PARTY_COLUMNS = `id, code, type, name, phone, credit_limit, current_balance,
       is_active, created_at, updated_at`;

function mapParty(row: PartyRow): PartyRecord {
  return {
    id: row.id,
    code: row.code,
    type: row.type,
    name: row.name,
    phone: row.phone,
    creditLimit: row.credit_limit,
    currentBalance: row.current_balance,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class PartiesRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findById(id: string, client?: PoolClient): Promise<PartyRecord | null> {
    const result = await this.runQuery<PartyRow>(
      `SELECT ${PARTY_COLUMNS} FROM parties WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapParty(row);
  }

  async lockForUpdate(id: string, client?: PoolClient): Promise<PartyRecord | null> {
    const result = await this.runQuery<PartyRow>(
      `SELECT ${PARTY_COLUMNS} FROM parties WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapParty(row);
  }

  async updateBalance(id: string, balance: string, client?: PoolClient): Promise<PartyRecord> {
    const result = await this.runQuery<PartyRow>(
      `UPDATE parties SET current_balance = $2 WHERE id = $1 RETURNING ${PARTY_COLUMNS}`,
      [id, balance],
      client,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('parties UPDATE returned no row');
    }
    return mapParty(row);
  }

  async listReconciliationSnapshots(
    client?: PoolClient,
  ): Promise<Array<{ partyId: string; code: string; currentBalance: string }>> {
    const result = await this.runQuery<
      {
        party_id: string;
        code: string;
        current_balance: string;
      } & QueryResultRow
    >(
      `SELECT id::text AS party_id, code, current_balance::text AS current_balance
         FROM parties
        ORDER BY id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      partyId: row.party_id,
      code: row.code,
      currentBalance: row.current_balance,
    }));
  }

  private runQuery<T extends QueryResultRow>(
    text: string,
    values: readonly unknown[],
    client?: PoolClient,
  ): Promise<QueryResult<T>> {
    return client === undefined
      ? this.databaseService.query<T>(text, [...values])
      : client.query<T>(text, [...values]);
  }
}
