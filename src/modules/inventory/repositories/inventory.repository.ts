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
  BatchStatus,
  InventoryBatchRecord,
  InventoryBatchReconciliation,
  StockMovementRecord,
  StockMovementType,
  StockRefType,
  WarehouseRecord,
} from '../inventory.types';

export interface NewWarehouse {
  code: string;
  nameAr: string;
  nameEn: string | null;
}

export interface NewBatch {
  warehouseId: string;
  itemId: string;
  batchNumber: string;
  unitCost: string;
  initialQty: string;
  remainingQty: string;
  productionDate: string | null;
  expiryDate: string | null;
}

export interface ReusableDestinationBatchQuery {
  warehouseId: string;
  itemId: string;
  batchNumber: string;
  unitCost: string;
  productionDate: string | null;
  expiryDate: string | null;
}

export interface NewStockMovement {
  warehouseId: string;
  itemId: string;
  batchId: string;
  movementType: StockMovementType;
  refType: StockRefType;
  refId: string | null;
  qtyChange: string;
  costSnapshot: string;
  balanceAfter: string;
  createdBy: string;
  sourceLineId: string | null;
  reversesMovementId: string | null;
}

interface WarehouseRow extends QueryResultRow {
  id: string;
  code: string;
  name_ar: string;
  name_en: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface InventoryBatchRow extends QueryResultRow {
  id: string;
  warehouse_id: string;
  item_id: string;
  batch_number: string;
  unit_cost: string;
  initial_qty: string;
  remaining_qty: string;
  production_date: Date | string | null;
  expiry_date: Date | string | null;
  status: BatchStatus;
  received_at: Date;
  created_at: Date;
  updated_at: Date;
}

interface InventoryBatchReconciliationRow extends QueryResultRow {
  id: string;
  batch_number: string;
  remaining_qty: string;
  ledger_total: string;
  latest_balance_after: string | null;
}

interface StockMovementRow extends QueryResultRow {
  id: string;
  warehouse_id: string;
  item_id: string;
  batch_id: string;
  movement_type: StockMovementType;
  ref_type: StockRefType;
  ref_id: string | null;
  qty_change: string;
  cost_snapshot: string;
  balance_after: string;
  created_by: string;
  source_line_id: string | null;
  reverses_movement_id: string | null;
  created_at: Date;
}

interface MovementIdRow extends QueryResultRow {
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

function toIsoDate(value: Date | string): string {
  if (!(value instanceof Date)) {
    return value;
  }

  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function mapWarehouse(row: WarehouseRow): WarehouseRecord {
  return {
    id: row.id,
    code: row.code,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBatch(row: InventoryBatchRow): InventoryBatchRecord {
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    itemId: row.item_id,
    batchNumber: row.batch_number,
    unitCost: row.unit_cost,
    initialQty: row.initial_qty,
    remainingQty: row.remaining_qty,
    productionDate: row.production_date === null ? null : toIsoDate(row.production_date),
    expiryDate: row.expiry_date === null ? null : toIsoDate(row.expiry_date),
    status: row.status,
    receivedAt: row.received_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMovement(row: StockMovementRow): StockMovementRecord {
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    itemId: row.item_id,
    batchId: row.batch_id,
    movementType: row.movement_type,
    refType: row.ref_type,
    refId: row.ref_id,
    qtyChange: row.qty_change,
    costSnapshot: row.cost_snapshot,
    balanceAfter: row.balance_after,
    createdBy: row.created_by,
    sourceLineId: row.source_line_id,
    reversesMovementId: row.reverses_movement_id,
    createdAt: row.created_at,
  };
}

const BATCH_COLUMNS = `id, warehouse_id, item_id, batch_number, unit_cost, initial_qty,
       remaining_qty, production_date, expiry_date, status, received_at, created_at, updated_at`;

const MOVEMENT_COLUMNS = `id::text AS id, warehouse_id, item_id, batch_id, movement_type,
       ref_type, ref_id, qty_change, cost_snapshot, balance_after, created_by,
       source_line_id, reverses_movement_id::text AS reverses_movement_id, created_at`;

@Injectable()
export class InventoryRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findWarehouseById(id: string, client?: PoolClient): Promise<WarehouseRecord | null> {
    const result = await this.runQuery<WarehouseRow>(
      `SELECT id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM warehouses
        WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapWarehouse(row);
  }

  async lockWarehouseForUpdate(id: string, client: PoolClient): Promise<WarehouseRecord | null> {
    const result = await this.runQuery<WarehouseRow>(
      `SELECT id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM warehouses
        WHERE id = $1
        FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapWarehouse(row);
  }

  async listWarehouses(client?: PoolClient): Promise<WarehouseRecord[]> {
    const result = await this.runQuery<WarehouseRow>(
      `SELECT id, code, name_ar, name_en, is_active, created_at, updated_at
         FROM warehouses
        ORDER BY code`,
      [],
      client,
    );
    return result.rows.map(mapWarehouse);
  }

  async insertWarehouse(input: NewWarehouse, client?: PoolClient): Promise<WarehouseRecord> {
    try {
      const result = await this.runQuery<WarehouseRow>(
        `INSERT INTO warehouses (code, name_ar, name_en)
         VALUES ($1, $2, $3)
         RETURNING id, code, name_ar, name_en, is_active, created_at, updated_at`,
        [input.code, input.nameAr, input.nameEn],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('warehouses INSERT returned no row');
      }
      return mapWarehouse(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Warehouse');
    }
  }

  async findBatchById(id: string, client?: PoolClient): Promise<InventoryBatchRecord | null> {
    const result = await this.runQuery<InventoryBatchRow>(
      `SELECT ${BATCH_COLUMNS}
         FROM inventory_batches
        WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapBatch(row);
  }

  async lockBatchForUpdate(id: string, client: PoolClient): Promise<InventoryBatchRecord | null> {
    const result = await this.runQuery<InventoryBatchRow>(
      `SELECT ${BATCH_COLUMNS}
         FROM inventory_batches
        WHERE id = $1
        FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapBatch(row);
  }

  async listBatches(
    warehouseId: string,
    itemId: string | undefined,
    client?: PoolClient,
  ): Promise<InventoryBatchRecord[]> {
    const result = await this.runQuery<InventoryBatchRow>(
      `SELECT ${BATCH_COLUMNS}
         FROM inventory_batches
        WHERE warehouse_id = $1
          AND ($2::uuid IS NULL OR item_id = $2)
        ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC`,
      [warehouseId, itemId ?? null],
      client,
    );
    return result.rows.map(mapBatch);
  }

  /**
   * Locks every FEFO-eligible layer for a warehouse/item in deterministic FEFO
   * order (expiry_date ASC NULLS LAST, received_at ASC, id ASC) using
   * SELECT ... FOR UPDATE. Lock acquisition order equals row order, so callers
   * must consume the result in order to preserve deterministic lock ordering.
   */
  async lockEligibleBatchesForUpdate(
    warehouseId: string,
    itemId: string,
    client: PoolClient,
  ): Promise<InventoryBatchRecord[]> {
    const result = await this.runQuery<InventoryBatchRow>(
      `SELECT ${BATCH_COLUMNS}
         FROM inventory_batches
        WHERE warehouse_id = $1
          AND item_id = $2
          AND status = 'ACTIVE'
          AND remaining_qty > 0
          AND (expiry_date IS NULL OR expiry_date >= current_date)
        ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id ASC
        FOR UPDATE`,
      [warehouseId, itemId],
      client,
    );
    return result.rows.map(mapBatch);
  }

  async findReusableDestinationBatchForUpdate(
    input: ReusableDestinationBatchQuery,
    client: PoolClient,
  ): Promise<InventoryBatchRecord | null> {
    const result = await this.runQuery<InventoryBatchRow>(
      `SELECT ${BATCH_COLUMNS}
         FROM inventory_batches
        WHERE warehouse_id = $1
          AND item_id = $2
          AND batch_number = $3
          AND unit_cost = $4
          AND production_date IS NOT DISTINCT FROM $5::date
          AND expiry_date IS NOT DISTINCT FROM $6::date
          AND status = 'ACTIVE'
        ORDER BY received_at ASC, id ASC
        LIMIT 1
        FOR UPDATE`,
      [
        input.warehouseId,
        input.itemId,
        input.batchNumber,
        input.unitCost,
        input.productionDate,
        input.expiryDate,
      ],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapBatch(row);
  }

  async insertBatch(input: NewBatch, client: PoolClient): Promise<InventoryBatchRecord> {
    try {
      const result = await this.runQuery<InventoryBatchRow>(
        `INSERT INTO inventory_batches
           (warehouse_id, item_id, batch_number, unit_cost, initial_qty,
            remaining_qty, production_date, expiry_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${BATCH_COLUMNS}`,
        [
          input.warehouseId,
          input.itemId,
          input.batchNumber,
          input.unitCost,
          input.initialQty,
          input.remainingQty,
          input.productionDate,
          input.expiryDate,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('inventory_batches INSERT returned no row');
      }
      return mapBatch(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Inventory batch');
    }
  }

  async insertStockMovement(
    input: NewStockMovement,
    client: PoolClient,
  ): Promise<StockMovementRecord> {
    try {
      const result = await this.runQuery<StockMovementRow>(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
            qty_change, cost_snapshot, balance_after, created_by,
            source_line_id, reverses_movement_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING ${MOVEMENT_COLUMNS}`,
        [
          input.warehouseId,
          input.itemId,
          input.batchId,
          input.movementType,
          input.refType,
          input.refId,
          input.qtyChange,
          input.costSnapshot,
          input.balanceAfter,
          input.createdBy,
          input.sourceLineId,
          input.reversesMovementId,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('stock_movements INSERT returned no row');
      }
      return mapMovement(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Stock movement');
    }
  }

  async findMovementById(id: string, client?: PoolClient): Promise<StockMovementRecord | null> {
    const result = await this.runQuery<StockMovementRow>(
      `SELECT ${MOVEMENT_COLUMNS}
         FROM stock_movements
        WHERE id = $1::bigint`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapMovement(row);
  }

  async findReversalMovementId(
    originalMovementId: string,
    client?: PoolClient,
  ): Promise<string | null> {
    const result = await this.runQuery<MovementIdRow>(
      `SELECT id::text AS id
         FROM stock_movements
        WHERE reverses_movement_id = $1::bigint
        LIMIT 1`,
      [originalMovementId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : row.id;
  }

  async listBatchReconciliation(client?: PoolClient): Promise<InventoryBatchReconciliation[]> {
    const result = await this.runQuery<InventoryBatchReconciliationRow>(
      `SELECT b.id::text AS id,
              b.batch_number,
              b.remaining_qty::text AS remaining_qty,
              COALESCE((
                SELECT SUM(m.qty_change)
                  FROM stock_movements m
                 WHERE m.batch_id = b.id
              ), 0)::text AS ledger_total,
              (
                SELECT m.balance_after::text
                  FROM stock_movements m
                 WHERE m.batch_id = b.id
                 ORDER BY m.id DESC
                 LIMIT 1
              ) AS latest_balance_after
         FROM inventory_batches b
        ORDER BY b.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      id: row.id,
      batchNumber: row.batch_number,
      remainingQty: row.remaining_qty,
      ledgerTotal: row.ledger_total,
      latestBalanceAfter: row.latest_balance_after,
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
