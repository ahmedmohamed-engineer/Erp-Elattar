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
  LandedCostMethod,
  PurchaseInvoicePaidAmountRecord,
  ProcurementDocumentStatus,
  PurchaseInvoiceLineRecord,
  PurchaseInvoiceRecord,
  PurchaseReturnLineRecord,
  PurchaseReturnRecord,
} from '../procurement.types';

export interface NewPurchaseInvoice {
  supplierId: string;
  warehouseId: string;
  invoiceDate: string;
  totalAmount: string;
  landedCostExtra: string;
  landedCostMethod: LandedCostMethod;
  createdBy: string;
  notes: string | null;
}

export interface NewPurchaseInvoiceLine {
  purchaseInvoiceId: string;
  itemId: string;
  itemUomId: string;
  enteredQty: string;
  baseQty: string;
  unitPrice: string;
  allocatedLandedCost: string;
  effectiveBaseCost: string;
  lineNo: number;
}

export interface NewPurchaseReturn {
  purchaseInvoiceId: string;
  returnDate: string;
  totalAmount: string;
  createdBy: string;
  notes: string | null;
}

export interface NewPurchaseReturnLine {
  purchaseReturnId: string;
  purchaseInvoiceItemId: string;
  batchId: string;
  baseQty: string;
  lineTotal: string;
  lineNo: number;
}

interface PurchaseInvoiceRow extends QueryResultRow {
  id: string;
  doc_no: string;
  supplier_id: string;
  warehouse_id: string;
  invoice_date: Date | string;
  status: ProcurementDocumentStatus;
  total_amount: string;
  paid_amount: string;
  landed_cost_extra: string;
  landed_cost_method: LandedCostMethod;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

interface PurchaseInvoiceLineRow extends QueryResultRow {
  id: string;
  purchase_invoice_id: string;
  item_id: string;
  item_uom_id: string;
  batch_id: string | null;
  entered_qty: string;
  base_qty: string;
  unit_price: string;
  allocated_landed_cost: string;
  effective_base_cost: string;
  line_no: number;
  created_at: Date;
  updated_at: Date;
}

interface PurchaseReturnRow extends QueryResultRow {
  id: string;
  doc_no: string;
  purchase_invoice_id: string;
  return_date: Date | string;
  status: ProcurementDocumentStatus;
  total_amount: string;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

interface PurchaseReturnLineRow extends QueryResultRow {
  id: string;
  purchase_return_id: string;
  purchase_invoice_item_id: string;
  batch_id: string;
  base_qty: string;
  line_total: string;
  line_no: number;
  created_at: Date;
  updated_at: Date;
}

interface TotalRow extends QueryResultRow {
  total: string;
}

interface InvoicePaidAmountRow extends QueryResultRow {
  id: string;
  paid_amount: string;
}

interface PartyBalanceImpactRow extends QueryResultRow {
  party_id: string;
  delta: string;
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

const INVOICE_COLUMNS = `id, doc_no, supplier_id, warehouse_id, invoice_date, status,
       total_amount, paid_amount, landed_cost_extra, landed_cost_method, created_by,
       posted_at, notes, created_at, updated_at`;

const INVOICE_LINE_COLUMNS = `id, purchase_invoice_id, item_id, item_uom_id, batch_id, entered_qty,
       base_qty, unit_price, allocated_landed_cost, effective_base_cost, line_no,
       created_at, updated_at`;

const RETURN_COLUMNS = `id, doc_no, purchase_invoice_id, return_date, status, total_amount,
       created_by, posted_at, notes, created_at, updated_at`;

const RETURN_LINE_COLUMNS = `id, purchase_return_id, purchase_invoice_item_id, batch_id, base_qty,
       line_total, line_no, created_at, updated_at`;

function mapInvoice(row: PurchaseInvoiceRow): PurchaseInvoiceRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    supplierId: row.supplier_id,
    warehouseId: row.warehouse_id,
    invoiceDate: toIsoDate(row.invoice_date),
    status: row.status,
    totalAmount: row.total_amount,
    paidAmount: row.paid_amount,
    landedCostExtra: row.landed_cost_extra,
    landedCostMethod: row.landed_cost_method,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInvoiceLine(row: PurchaseInvoiceLineRow): PurchaseInvoiceLineRecord {
  return {
    id: row.id,
    purchaseInvoiceId: row.purchase_invoice_id,
    itemId: row.item_id,
    itemUomId: row.item_uom_id,
    batchId: row.batch_id,
    enteredQty: row.entered_qty,
    baseQty: row.base_qty,
    unitPrice: row.unit_price,
    allocatedLandedCost: row.allocated_landed_cost,
    effectiveBaseCost: row.effective_base_cost,
    lineNo: row.line_no,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapReturn(row: PurchaseReturnRow): PurchaseReturnRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    purchaseInvoiceId: row.purchase_invoice_id,
    returnDate: toIsoDate(row.return_date),
    status: row.status,
    totalAmount: row.total_amount,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapReturnLine(row: PurchaseReturnLineRow): PurchaseReturnLineRecord {
  return {
    id: row.id,
    purchaseReturnId: row.purchase_return_id,
    purchaseInvoiceItemId: row.purchase_invoice_item_id,
    batchId: row.batch_id,
    baseQty: row.base_qty,
    lineTotal: row.line_total,
    lineNo: row.line_no,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class ProcurementRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async insertInvoice(
    input: NewPurchaseInvoice,
    client?: PoolClient,
  ): Promise<PurchaseInvoiceRecord> {
    try {
      const result = await this.runQuery<PurchaseInvoiceRow>(
        `INSERT INTO purchase_invoices
           (supplier_id, warehouse_id, invoice_date, total_amount, landed_cost_extra,
            landed_cost_method, created_by, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${INVOICE_COLUMNS}`,
        [
          input.supplierId,
          input.warehouseId,
          input.invoiceDate,
          input.totalAmount,
          input.landedCostExtra,
          input.landedCostMethod,
          input.createdBy,
          input.notes,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'purchase_invoices', mapInvoice);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase invoice');
    }
  }

  async findInvoiceById(id: string, client?: PoolClient): Promise<PurchaseInvoiceRecord | null> {
    const result = await this.runQuery<PurchaseInvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM purchase_invoices WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapInvoice(row);
  }

  async lockInvoiceForUpdate(
    id: string,
    client: PoolClient,
  ): Promise<PurchaseInvoiceRecord | null> {
    const result = await this.runQuery<PurchaseInvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM purchase_invoices WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapInvoice(row);
  }

  async markInvoicePosted(id: string, client: PoolClient): Promise<PurchaseInvoiceRecord> {
    try {
      const result = await this.runQuery<PurchaseInvoiceRow>(
        `UPDATE purchase_invoices
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${INVOICE_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Purchase invoice is not in DRAFT status', {
          purchaseInvoiceId: id,
        });
      }
      return mapInvoice(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase invoice');
    }
  }

  async insertInvoiceLine(
    input: NewPurchaseInvoiceLine,
    client?: PoolClient,
  ): Promise<PurchaseInvoiceLineRecord> {
    try {
      const result = await this.runQuery<PurchaseInvoiceLineRow>(
        `INSERT INTO purchase_invoice_items
           (purchase_invoice_id, item_id, item_uom_id, entered_qty, base_qty, unit_price,
            allocated_landed_cost, effective_base_cost, line_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${INVOICE_LINE_COLUMNS}`,
        [
          input.purchaseInvoiceId,
          input.itemId,
          input.itemUomId,
          input.enteredQty,
          input.baseQty,
          input.unitPrice,
          input.allocatedLandedCost,
          input.effectiveBaseCost,
          input.lineNo,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'purchase_invoice_items', mapInvoiceLine);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase invoice line');
    }
  }

  async listInvoiceLines(
    invoiceId: string,
    client?: PoolClient,
  ): Promise<PurchaseInvoiceLineRecord[]> {
    const result = await this.runQuery<PurchaseInvoiceLineRow>(
      `SELECT ${INVOICE_LINE_COLUMNS}
         FROM purchase_invoice_items
        WHERE purchase_invoice_id = $1
        ORDER BY line_no`,
      [invoiceId],
      client,
    );
    return result.rows.map(mapInvoiceLine);
  }

  async setInvoiceLineBatch(
    lineId: string,
    batchId: string,
    client: PoolClient,
  ): Promise<PurchaseInvoiceLineRecord> {
    try {
      const result = await this.runQuery<PurchaseInvoiceLineRow>(
        `UPDATE purchase_invoice_items
            SET batch_id = $2
          WHERE id = $1
          RETURNING ${INVOICE_LINE_COLUMNS}`,
        [lineId, batchId],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('purchase_invoice_items UPDATE returned no row');
      }
      return mapInvoiceLine(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase invoice line');
    }
  }

  async updatePaidAmount(
    invoiceId: string,
    paidAmount: string,
    client: PoolClient,
  ): Promise<PurchaseInvoiceRecord> {
    try {
      const result = await this.runQuery<PurchaseInvoiceRow>(
        `UPDATE purchase_invoices
            SET paid_amount = $2
          WHERE id = $1
          RETURNING ${INVOICE_COLUMNS}`,
        [invoiceId, paidAmount],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('purchase_invoices UPDATE returned no row');
      }
      return mapInvoice(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase invoice');
    }
  }

  async insertReturn(input: NewPurchaseReturn, client?: PoolClient): Promise<PurchaseReturnRecord> {
    try {
      const result = await this.runQuery<PurchaseReturnRow>(
        `INSERT INTO purchase_returns
           (purchase_invoice_id, return_date, total_amount, created_by, notes)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${RETURN_COLUMNS}`,
        [
          input.purchaseInvoiceId,
          input.returnDate,
          input.totalAmount,
          input.createdBy,
          input.notes,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'purchase_returns', mapReturn);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase return');
    }
  }

  async findReturnById(id: string, client?: PoolClient): Promise<PurchaseReturnRecord | null> {
    const result = await this.runQuery<PurchaseReturnRow>(
      `SELECT ${RETURN_COLUMNS} FROM purchase_returns WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapReturn(row);
  }

  async lockReturnForUpdate(id: string, client: PoolClient): Promise<PurchaseReturnRecord | null> {
    const result = await this.runQuery<PurchaseReturnRow>(
      `SELECT ${RETURN_COLUMNS} FROM purchase_returns WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapReturn(row);
  }

  async markReturnPosted(id: string, client: PoolClient): Promise<PurchaseReturnRecord> {
    try {
      const result = await this.runQuery<PurchaseReturnRow>(
        `UPDATE purchase_returns
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${RETURN_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Purchase return is not in DRAFT status', {
          purchaseReturnId: id,
        });
      }
      return mapReturn(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase return');
    }
  }

  async insertReturnLine(
    input: NewPurchaseReturnLine,
    client?: PoolClient,
  ): Promise<PurchaseReturnLineRecord> {
    try {
      const result = await this.runQuery<PurchaseReturnLineRow>(
        `INSERT INTO purchase_return_items
           (purchase_return_id, purchase_invoice_item_id, batch_id, base_qty, line_total, line_no)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${RETURN_LINE_COLUMNS}`,
        [
          input.purchaseReturnId,
          input.purchaseInvoiceItemId,
          input.batchId,
          input.baseQty,
          input.lineTotal,
          input.lineNo,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'purchase_return_items', mapReturnLine);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Purchase return line');
    }
  }

  async listReturnLines(
    returnId: string,
    client?: PoolClient,
  ): Promise<PurchaseReturnLineRecord[]> {
    const result = await this.runQuery<PurchaseReturnLineRow>(
      `SELECT ${RETURN_LINE_COLUMNS}
         FROM purchase_return_items
        WHERE purchase_return_id = $1
        ORDER BY line_no`,
      [returnId],
      client,
    );
    return result.rows.map(mapReturnLine);
  }

  async sumPostedReturnedBaseQty(
    purchaseInvoiceItemId: string,
    client?: PoolClient,
  ): Promise<string> {
    const result = await this.runQuery<TotalRow>(
      `SELECT COALESCE(SUM(pri.base_qty), 0)::text AS total
         FROM purchase_return_items pri
         JOIN purchase_returns pr ON pr.id = pri.purchase_return_id
        WHERE pri.purchase_invoice_item_id = $1
          AND pr.status = 'POSTED'`,
      [purchaseInvoiceItemId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? '0' : row.total;
  }

  private requireRow<TRow extends QueryResultRow, TRecord>(
    row: TRow | undefined,
    table: string,
    map: (row: TRow) => TRecord,
  ): TRecord {
    if (row === undefined) {
      throw new Error(`${table} INSERT returned no row`);
    }
    return map(row);
  }

  async listInvoicePaidAmounts(client?: PoolClient): Promise<PurchaseInvoicePaidAmountRecord[]> {
    const result = await this.runQuery<InvoicePaidAmountRow>(
      `SELECT id::text AS id, paid_amount::text AS paid_amount
         FROM purchase_invoices
        ORDER BY id`,
      [],
      client,
    );
    return result.rows.map((row) => ({ id: row.id, paidAmount: row.paid_amount }));
  }

  async listPostedPartyBalanceImpacts(
    client?: PoolClient,
  ): Promise<Array<{ partyId: string; delta: string }>> {
    const result = await this.runQuery<PartyBalanceImpactRow>(
      `SELECT party_id, SUM(delta)::text AS delta
         FROM (
           SELECT supplier_id::text AS party_id, -total_amount AS delta
             FROM purchase_invoices
            WHERE status = 'POSTED'
           UNION ALL
           SELECT pi.supplier_id::text AS party_id, pr.total_amount AS delta
             FROM purchase_returns pr
             JOIN purchase_invoices pi ON pi.id = pr.purchase_invoice_id
            WHERE pr.status = 'POSTED'
         ) impacts
        GROUP BY party_id
        ORDER BY party_id`,
      [],
      client,
    );
    return result.rows.map((row) => ({ partyId: row.party_id, delta: row.delta }));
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
