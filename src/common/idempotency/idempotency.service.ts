import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { DuplicateResourceException } from '../exceptions/domain-exceptions';

export type IdempotencyStatus = 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export interface IdempotencyClaim {
  id: string;
  status: IdempotencyStatus;
  claimed: boolean;
  resourceType: string | null;
  resourceId: string | null;
  responseBody: unknown;
}

export interface IdempotencyCompletion {
  resourceType?: string;
  resourceId?: string;
  responseBody?: unknown;
}

interface IdempotencyKeyRow extends QueryResultRow {
  id: string;
  status: IdempotencyStatus;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_body: unknown;
}

const KEY_COLUMNS = 'id, status, request_hash, resource_type, resource_id, response_body';

/**
 * Claims, completes, and fails rows in `idempotency_keys` inside the caller's
 * transaction (the same transaction as the mutation). Callers claim before the
 * write and complete with the result afterwards; a duplicate claim returns the
 * stored status/result instead of performing the mutation again.
 */
@Injectable()
export class IdempotencyService {
  async claim(
    scope: string,
    key: string,
    requestHash: string,
    client: PoolClient,
  ): Promise<IdempotencyClaim> {
    const inserted = await client.query<IdempotencyKeyRow>(
      `INSERT INTO idempotency_keys (scope, key, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (scope, key) DO NOTHING
       RETURNING ${KEY_COLUMNS}`,
      [scope, key, requestHash],
    );
    const insertedRow = inserted.rows[0];
    if (insertedRow !== undefined) {
      return {
        id: insertedRow.id,
        status: insertedRow.status,
        claimed: true,
        resourceType: insertedRow.resource_type,
        resourceId: insertedRow.resource_id,
        responseBody: insertedRow.response_body,
      };
    }

    const existing = await client.query<IdempotencyKeyRow>(
      `SELECT ${KEY_COLUMNS}
         FROM idempotency_keys
        WHERE scope = $1 AND key = $2
        FOR UPDATE`,
      [scope, key],
    );
    const row = existing.rows[0];
    if (row === undefined) {
      throw new Error('idempotency_keys row disappeared after unique conflict');
    }
    if (row.request_hash !== requestHash) {
      throw new DuplicateResourceException('Idempotency key', 'request_hash', requestHash, {
        scope,
        key,
      });
    }

    return {
      id: row.id,
      status: row.status,
      claimed: false,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      responseBody: row.response_body,
    };
  }

  async complete(id: string, completion: IdempotencyCompletion, client: PoolClient): Promise<void> {
    await client.query(
      `UPDATE idempotency_keys
          SET status = 'COMPLETED',
              resource_type = $2,
              resource_id = $3,
              response_body = $4,
              completed_at = now()
        WHERE id = $1`,
      [
        id,
        completion.resourceType ?? null,
        completion.resourceId ?? null,
        completion.responseBody === undefined ? null : JSON.stringify(completion.responseBody),
      ],
    );
  }

  async fail(id: string, client: PoolClient): Promise<void> {
    await client.query(`UPDATE idempotency_keys SET status = 'FAILED' WHERE id = $1`, [id]);
  }
}
