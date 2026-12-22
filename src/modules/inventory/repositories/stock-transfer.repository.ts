import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import {
  ConcurrentModificationException,
  DomainValidationException,
  DuplicateResourceException,
  ImmutableDocumentException,
  InvalidReferenceException,
} from '../../../common/exceptions/domain-exceptions';
import type {
  StockTransferLineRecord,
  StockTransferRecord,
  StockTransferStatus,
} from '../stock-transfer.types';

export interface NewStockTransfer {
  fromWarehouseId: string;
  toWarehouseId: string;
  createdBy: string;
  notes: string | null;
  reversesTransferId: string | null;
}

export interface NewStockTransferLine {
  transferId: string;
  itemId: string;
  sourceBatchId: string;
  baseQty: string;
  lineNo: number;
}

interface StockTransferRow extends QueryResultRow {
  id: string;
  doc_no: string;
  from_warehouse_id: string;
  to_warehouse_id: string;
  status: StockTransferStatus;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  reverses_transfer_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface StockTransferLineRow extends QueryResultRow {
  id: string;
  transfer_id: string;
  item_id: string;
  source_batch_id: string;
  dest_batch_id: string | null;
  base_qty: string;
  line_no: number;
  created_at: Date;
  updated_at: Date;
}

interface TransferIdRow extends QueryResultRow {
  id: string;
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

const TRANSFER_COLUMNS = `id, doc_no, from_warehouse_id, to_warehouse_id, status, created_by,
       posted_at, notes, reverses_transfer_id, created_at, updated_at`;

const TRANSFER_LINE_COLUMNS = `id, transfer_id, item_id, source_batch_id, dest_batch_id,
       base_qty, line_no, created_at, updated_at`;

function mapTransfer(row: StockTransferRow): StockTransferRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    fromWarehouseId: row.from_warehouse_id,
    toWarehouseId: row.to_warehouse_id,
    status: row.status,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    reversesTransferId: row.reverses_transfer_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTransferLine(row: StockTransferLineRow): StockTransferLineRecord {
  return {
    id: row.id,
    transferId: row.transfer_id,
    itemId: row.item_id,
    sourceBatchId: row.source_batch_id,
    destBatchId: row.dest_batch_id,
    baseQty: row.base_qty,
    lineNo: row.line_no,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class StockTransferRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async insertTransfer(input: NewStockTransfer, client?: PoolClient): Promise<StockTransferRecord> {
    try {
      const result = await this.runQuery<StockTransferRow>(
        `INSERT INTO stock_transfers
           (from_warehouse_id, to_warehouse_id, created_by, notes, reverses_transfer_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${TRANSFER_COLUMNS}`,
        [
          input.fromWarehouseId,
          input.toWarehouseId,
          input.createdBy,
          input.notes,
          input.reversesTransferId,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'stock_transfers', mapTransfer);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Stock transfer');
    }
  }

  async insertLine(
    input: NewStockTransferLine,
    client?: PoolClient,
  ): Promise<StockTransferLineRecord> {
    try {
      const result = await this.runQuery<StockTransferLineRow>(
        `INSERT INTO stock_transfer_items
           (transfer_id, item_id, source_batch_id, base_qty, line_no)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${TRANSFER_LINE_COLUMNS}`,
        [input.transferId, input.itemId, input.sourceBatchId, input.baseQty, input.lineNo],
        client,
      );
      return this.requireRow(result.rows[0], 'stock_transfer_items', mapTransferLine);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Stock transfer line');
    }
  }

  async findById(id: string, client?: PoolClient): Promise<StockTransferRecord | null> {
    const result = await this.runQuery<StockTransferRow>(
      `SELECT ${TRANSFER_COLUMNS} FROM stock_transfers WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapTransfer(row);
  }

  async lockForUpdate(id: string, client: PoolClient): Promise<StockTransferRecord | null> {
    const result = await this.runQuery<StockTransferRow>(
      `SELECT ${TRANSFER_COLUMNS} FROM stock_transfers WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapTransfer(row);
  }

  async listLines(transferId: string, client?: PoolClient): Promise<StockTransferLineRecord[]> {
    const result = await this.runQuery<StockTransferLineRow>(
      `SELECT ${TRANSFER_LINE_COLUMNS}
         FROM stock_transfer_items
        WHERE transfer_id = $1
        ORDER BY line_no`,
      [transferId],
      client,
    );
    return result.rows.map(mapTransferLine);
  }

  async setLineDestBatch(
    lineId: string,
    destBatchId: string,
    client: PoolClient,
  ): Promise<StockTransferLineRecord> {
    try {
      const result = await this.runQuery<StockTransferLineRow>(
        `UPDATE stock_transfer_items
            SET dest_batch_id = $2
          WHERE id = $1
          RETURNING ${TRANSFER_LINE_COLUMNS}`,
        [lineId, destBatchId],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('stock_transfer_items UPDATE returned no row');
      }
      return mapTransferLine(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Stock transfer line');
    }
  }

  async markPosted(id: string, client: PoolClient): Promise<StockTransferRecord> {
    try {
      const result = await this.runQuery<StockTransferRow>(
        `UPDATE stock_transfers
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${TRANSFER_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Stock transfer is not in DRAFT status', {
          transferId: id,
        });
      }
      return mapTransfer(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Stock transfer');
    }
  }

  async findReversalId(originalTransferId: string, client?: PoolClient): Promise<string | null> {
    const result = await this.runQuery<TransferIdRow>(
      `SELECT id
         FROM stock_transfers
        WHERE reverses_transfer_id = $1
        LIMIT 1`,
      [originalTransferId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : row.id;
  }

  private requireRow<T extends QueryResultRow, R>(
    row: T | undefined,
    table: string,
    map: (row: T) => R,
  ): R {
    if (row === undefined) {
      throw new Error(`${table} INSERT returned no row`);
    }
    return map(row);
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

  private rethrowMapped(error: unknown, resource: string): never {
    if (isPostgresError(error)) {
      switch (error.code) {
        case '23505':
          throw new DuplicateResourceException(
            resource,
            error.constraint ?? 'unique constraint',
            error.detail ?? 'duplicate value',
          );
        case '23503':
          throw new InvalidReferenceException(`${resource}: referenced record does not exist`, {
            constraint: error.constraint,
          });
        case '23514':
          throw new DomainValidationException(`${resource}: database check constraint violated`, {
            constraint: error.constraint,
            detail: error.detail,
          });
        case '55000':
          throw new ImmutableDocumentException(`${resource} row cannot be mutated`, {
            constraint: error.constraint,
            detail: error.detail,
          });
        case '40001':
        case '40P01':
          throw new ConcurrentModificationException(`${resource}: retry the transaction`, {
            sqlState: error.code,
          });
        default:
          break;
      }
    }
    throw error;
  }
}
