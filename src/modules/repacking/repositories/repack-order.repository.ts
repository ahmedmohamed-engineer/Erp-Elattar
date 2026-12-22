import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import type {
  NewRepackOrderInput,
  NewRepackOrderLineInput,
  RepackOrderLineRecord,
  RepackOrderRecord,
} from '../repacking.types';

interface RepackOrderRow {
  id: string;
  doc_no: string;
  warehouse_id: string;
  order_type: RepackOrderRecord['orderType'];
  wastage_treatment: RepackOrderRecord['wastageTreatment'];
  status: RepackOrderRecord['status'];
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  reverses_repack_order_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface RepackOrderLineRow {
  id: string;
  repack_order_id: string;
  direction: RepackOrderLineRecord['direction'];
  item_id: string;
  batch_id: string | null;
  uom_id: string;
  entered_qty: string;
  base_qty: string;
  allocated_cost: string | null;
  line_no: number;
  created_at: Date;
  updated_at: Date;
}

function mapOrder(row: RepackOrderRow): RepackOrderRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    warehouseId: row.warehouse_id,
    orderType: row.order_type,
    wastageTreatment: row.wastage_treatment,
    status: row.status,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    reversesRepackOrderId: row.reverses_repack_order_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapLine(row: RepackOrderLineRow): RepackOrderLineRecord {
  return {
    id: row.id,
    repackOrderId: row.repack_order_id,
    direction: row.direction,
    itemId: row.item_id,
    batchId: row.batch_id,
    uomId: row.uom_id,
    enteredQty: row.entered_qty,
    baseQty: row.base_qty,
    allocatedCost: row.allocated_cost,
    lineNo: row.line_no,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class RepackOrderRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async insertOrder(input: NewRepackOrderInput, client: PoolClient): Promise<RepackOrderRecord> {
    const result = await client.query<RepackOrderRow>(
      `INSERT INTO repack_orders
         (warehouse_id, order_type, wastage_treatment, created_by, notes, reverses_repack_order_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        input.warehouseId,
        input.orderType,
        input.wastageTreatment,
        input.createdBy,
        input.notes,
        input.reversesRepackOrderId,
      ],
    );
    return mapOrder(result.rows[0]!);
  }

  async insertLine(
    input: NewRepackOrderLineInput,
    client: PoolClient,
  ): Promise<RepackOrderLineRecord> {
    const result = await client.query<RepackOrderLineRow>(
      `INSERT INTO repack_order_lines
         (repack_order_id, direction, item_id, batch_id, uom_id,
          entered_qty, base_qty, allocated_cost, line_no)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        input.repackOrderId,
        input.direction,
        input.itemId,
        input.batchId,
        input.uomId,
        input.enteredQty,
        input.baseQty,
        input.allocatedCost,
        input.lineNo,
      ],
    );
    return mapLine(result.rows[0]!);
  }

  async findById(orderId: string, client?: PoolClient): Promise<RepackOrderRecord | null> {
    const runner = client ?? this.database.pool;
    const result = await runner.query<RepackOrderRow>(`SELECT * FROM repack_orders WHERE id = $1`, [
      orderId,
    ]);
    return result.rows[0] ? mapOrder(result.rows[0]) : null;
  }

  async lockForUpdate(orderId: string, client: PoolClient): Promise<RepackOrderRecord | null> {
    const result = await client.query<RepackOrderRow>(
      `SELECT * FROM repack_orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    return result.rows[0] ? mapOrder(result.rows[0]) : null;
  }

  async listLines(orderId: string, client?: PoolClient): Promise<RepackOrderLineRecord[]> {
    const runner = client ?? this.database.pool;
    const result = await runner.query<RepackOrderLineRow>(
      `SELECT * FROM repack_order_lines WHERE repack_order_id = $1 ORDER BY line_no ASC`,
      [orderId],
    );
    return result.rows.map(mapLine);
  }

  async findReversalId(originalOrderId: string, client: PoolClient): Promise<string | null> {
    const result = await client.query<{ id: string }>(
      `SELECT id FROM repack_orders WHERE reverses_repack_order_id = $1`,
      [originalOrderId],
    );
    return result.rows[0]?.id ?? null;
  }

  async saveLinePosting(
    lineId: string,
    batchId: string,
    allocatedCost: string | null,
    client: PoolClient,
  ): Promise<RepackOrderLineRecord> {
    const result = await client.query<RepackOrderLineRow>(
      `UPDATE repack_order_lines
          SET batch_id = $2, allocated_cost = $3
        WHERE id = $1
       RETURNING *`,
      [lineId, batchId, allocatedCost],
    );
    return mapLine(result.rows[0]!);
  }

  async markPosted(orderId: string, client: PoolClient): Promise<RepackOrderRecord> {
    const result = await client.query<RepackOrderRow>(
      `UPDATE repack_orders SET status = 'POSTED', posted_at = now() WHERE id = $1 RETURNING *`,
      [orderId],
    );
    return mapOrder(result.rows[0]!);
  }
}
