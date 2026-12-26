import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import {
  DomainValidationException,
  DuplicateResourceException,
  InvalidReferenceException,
} from '../../../common/exceptions/domain-exceptions';
import type { PartyRecord, PartyType } from '../parties.types';

export interface NewParty {
  code: string;
  type: PartyType;
  name: string;
  phone: string | null;
  creditLimit: string | null;
  isActive: boolean;
}

export interface PartyChanges {
  code?: string;
  type?: PartyType;
  name?: string;
  phone?: string | null;
  creditLimit?: string | null;
  isActive?: boolean;
}

export interface ListPartiesFilter {
  type?: PartyType;
  isActive?: boolean;
  search?: string;
  limit: number;
  offset: number;
}

export interface PartyPage {
  items: PartyRecord[];
  total: number;
}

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

interface CountRow extends QueryResultRow {
  total: number;
}

interface PostgresError {
  code: string;
  constraint?: string;
  detail?: string;
}

function isPostgresError(error: unknown): error is PostgresError {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return typeof error.code === 'string';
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

  async listParties(filter: ListPartiesFilter, client?: PoolClient): Promise<PartyPage> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.type !== undefined) {
      values.push(filter.type);
      conditions.push(`type = $${values.length}::party_type`);
    }
    if (filter.isActive !== undefined) {
      values.push(filter.isActive);
      conditions.push(`is_active = $${values.length}`);
    }
    if (filter.search !== undefined && filter.search.trim() !== '') {
      const escaped = filter.search.trim().replace(/[\\%_]/g, '\\$&');
      values.push(`%${escaped}%`);
      conditions.push(
        `(code ILIKE $${values.length} ESCAPE '\\' OR name ILIKE $${values.length} ESCAPE '\\' OR COALESCE(phone, '') ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    const whereClause = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
    const countResult = await this.runQuery<CountRow>(
      `SELECT count(*)::int AS total FROM parties ${whereClause}`,
      values,
      client,
    );
    const total = countResult.rows[0]?.total ?? 0;

    const listValues = [...values, filter.limit, filter.offset];
    const limitParam = values.length + 1;
    const offsetParam = values.length + 2;
    const result = await this.runQuery<PartyRow>(
      `SELECT ${PARTY_COLUMNS}
         FROM parties
         ${whereClause}
        ORDER BY created_at, id
        LIMIT $${limitParam} OFFSET $${offsetParam}`,
      listValues,
      client,
    );

    return {
      items: result.rows.map(mapParty),
      total,
    };
  }

  async insertParty(input: NewParty, client?: PoolClient): Promise<PartyRecord> {
    try {
      const result = await this.runQuery<PartyRow>(
        `INSERT INTO parties (code, type, name, phone, credit_limit, is_active)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${PARTY_COLUMNS}`,
        [input.code, input.type, input.name, input.phone, input.creditLimit, input.isActive],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('parties INSERT returned no row');
      }
      return mapParty(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Party', 'code', input.code);
    }
  }

  async updateParty(id: string, changes: PartyChanges, client?: PoolClient): Promise<PartyRecord> {
    const assignments: string[] = [];
    const values: unknown[] = [];

    if (changes.code !== undefined) {
      values.push(changes.code);
      assignments.push(`code = $${values.length}`);
    }
    if (changes.type !== undefined) {
      values.push(changes.type);
      assignments.push(`type = $${values.length}`);
    }
    if (changes.name !== undefined) {
      values.push(changes.name);
      assignments.push(`name = $${values.length}`);
    }
    if (changes.phone !== undefined) {
      values.push(changes.phone);
      assignments.push(`phone = $${values.length}`);
    }
    if (changes.creditLimit !== undefined) {
      values.push(changes.creditLimit);
      assignments.push(`credit_limit = $${values.length}`);
    }
    if (changes.isActive !== undefined) {
      values.push(changes.isActive);
      assignments.push(`is_active = $${values.length}`);
    }

    if (assignments.length === 0) {
      throw new DomainValidationException('At least one field must be provided for update');
    }

    values.push(id);
    const idParam = values.length;
    assignments.push('updated_at = now()');

    try {
      const result = await this.runQuery<PartyRow>(
        `UPDATE parties
            SET ${assignments.join(', ')}
          WHERE id = $${idParam}
          RETURNING ${PARTY_COLUMNS}`,
        values,
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('parties UPDATE returned no row');
      }
      return mapParty(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Party', 'code', changes.code ?? '');
    }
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

  private rethrowMapped(error: unknown, resource: string, field: string, value: string): never {
    if (isPostgresError(error)) {
      switch (error.code) {
        case '23505':
          throw new DuplicateResourceException(
            resource,
            field,
            value === '' ? (error.detail ?? 'duplicate value') : value,
          );
        case '23503':
          throw new InvalidReferenceException(`${resource}: referenced record does not exist`, {
            constraint: error.constraint,
          });
        case '23514':
          throw new DomainValidationException(`${resource}: database check constraint violated`, {
            constraint: error.constraint,
          });
        default:
          break;
      }
    }
    throw error;
  }
}
