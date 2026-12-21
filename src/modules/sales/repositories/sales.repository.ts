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
  SaleChannel,
  InvoicePaidAmountRecord,
  SalesAllocationDetail,
  SalesInvoiceCogsReconciliation,
  SalesDocumentStatus,
  SalesInvoiceItemBatchRecord,
  SalesInvoiceLineRecord,
  SalesInvoiceRecord,
  SalesReturnLineRecord,
  SalesReturnRecord,
} from '../sales.types';

export interface NewSalesInvoice {
  customerId: string | null;
  warehouseId: string;
  saleChannel: SaleChannel;
  invoiceDate: string;
  totalAmount: string;
  createdBy: string;
  notes: string | null;
}

export interface NewSalesInvoiceLine {
  salesInvoiceId: string;
  itemId: string;
  itemUomId: string;
  enteredQty: string;
  baseQty: string;
  unitSellPrice: string;
  lineTotal: string;
  lineNo: number;
}

export interface NewSalesInvoiceItemBatch {
  salesInvoiceItemId: string;
  batchId: string;
  deductedBaseQty: string;
  unitCostPrice: string;
  lineCogs: string;
}

export interface NewSalesReturn {
  salesInvoiceId: string;
  returnDate: string;
  totalAmount: string;
  createdBy: string;
  notes: string | null;
}

export interface NewSalesReturnLine {
  salesReturnId: string;
  salesInvoiceItemBatchId: string;
  baseQty: string;
  lineTotal: string;
  lineNo: number;
}

interface SalesInvoiceRow extends QueryResultRow {
  id: string;
  doc_no: string;
  customer_id: string | null;
  warehouse_id: string;
  sale_channel: SaleChannel;
  invoice_date: Date | string;
  status: SalesDocumentStatus;
  total_amount: string;
  paid_amount: string;
  total_cogs: string;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

interface SalesInvoiceLineRow extends QueryResultRow {
  id: string;
  sales_invoice_id: string;
  item_id: string;
  item_uom_id: string;
  entered_qty: string;
  base_qty: string;
  unit_sell_price: string;
  line_total: string;
  line_no: number;
  created_at: Date;
  updated_at: Date;
}

interface SalesItemBatchRow extends QueryResultRow {
  id: string;
  sales_invoice_item_id: string;
  batch_id: string;
  deducted_base_qty: string;
  unit_cost_price: string;
  line_cogs: string;
  created_at: Date;
}

interface SalesAllocationDetailRow extends SalesItemBatchRow {
  item_id: string;
  sales_invoice_id: string;
  sales_invoice_item_base_qty: string;
  sales_invoice_item_line_total: string;
}

interface SalesReturnRow extends QueryResultRow {
  id: string;
  doc_no: string;
  sales_invoice_id: string;
  return_date: Date | string;
  status: SalesDocumentStatus;
  total_amount: string;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

interface SalesReturnLineRow extends QueryResultRow {
  id: string;
  sales_return_id: string;
  sales_invoice_item_batch_id: string;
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

interface InvoiceCogsReconciliationRow extends QueryResultRow {
  id: string;
  total_cogs: string;
  computed_cogs: string;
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

const INVOICE_COLUMNS = `id, doc_no, customer_id, warehouse_id, sale_channel, invoice_date,
       status, total_amount, paid_amount, total_cogs, created_by, posted_at, notes,
       created_at, updated_at`;

const INVOICE_LINE_COLUMNS = `id, sales_invoice_id, item_id, item_uom_id, entered_qty, base_qty,
       unit_sell_price, line_total, line_no, created_at, updated_at`;

const ITEM_BATCH_COLUMNS = `id, sales_invoice_item_id, batch_id, deducted_base_qty,
       unit_cost_price, line_cogs, created_at`;

const RETURN_COLUMNS = `id, doc_no, sales_invoice_id, return_date, status, total_amount,
       created_by, posted_at, notes, created_at, updated_at`;

const RETURN_LINE_COLUMNS = `id, sales_return_id, sales_invoice_item_batch_id, base_qty,
       line_total, line_no, created_at, updated_at`;

function mapInvoice(row: SalesInvoiceRow): SalesInvoiceRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    customerId: row.customer_id,
    warehouseId: row.warehouse_id,
    saleChannel: row.sale_channel,
    invoiceDate: toIsoDate(row.invoice_date),
    status: row.status,
    totalAmount: row.total_amount,
    paidAmount: row.paid_amount,
    totalCogs: row.total_cogs,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInvoiceLine(row: SalesInvoiceLineRow): SalesInvoiceLineRecord {
  return {
    id: row.id,
    salesInvoiceId: row.sales_invoice_id,
    itemId: row.item_id,
    itemUomId: row.item_uom_id,
    enteredQty: row.entered_qty,
    baseQty: row.base_qty,
    unitSellPrice: row.unit_sell_price,
    lineTotal: row.line_total,
    lineNo: row.line_no,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapItemBatch(row: SalesItemBatchRow): SalesInvoiceItemBatchRecord {
  return {
    id: row.id,
    salesInvoiceItemId: row.sales_invoice_item_id,
    batchId: row.batch_id,
    deductedBaseQty: row.deducted_base_qty,
    unitCostPrice: row.unit_cost_price,
    lineCogs: row.line_cogs,
    createdAt: row.created_at,
  };
}

function mapAllocationDetail(row: SalesAllocationDetailRow): SalesAllocationDetail {
  return {
    ...mapItemBatch(row),
    itemId: row.item_id,
    salesInvoiceId: row.sales_invoice_id,
    salesInvoiceItemBaseQty: row.sales_invoice_item_base_qty,
    salesInvoiceItemLineTotal: row.sales_invoice_item_line_total,
  };
}

function mapReturn(row: SalesReturnRow): SalesReturnRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    salesInvoiceId: row.sales_invoice_id,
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

function mapReturnLine(row: SalesReturnLineRow): SalesReturnLineRecord {
  return {
    id: row.id,
    salesReturnId: row.sales_return_id,
    salesInvoiceItemBatchId: row.sales_invoice_item_batch_id,
    baseQty: row.base_qty,
    lineTotal: row.line_total,
    lineNo: row.line_no,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class SalesRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async insertInvoice(input: NewSalesInvoice, client?: PoolClient): Promise<SalesInvoiceRecord> {
    try {
      const result = await this.runQuery<SalesInvoiceRow>(
        `INSERT INTO sales_invoices
           (customer_id, warehouse_id, sale_channel, invoice_date, total_amount, created_by, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${INVOICE_COLUMNS}`,
        [
          input.customerId,
          input.warehouseId,
          input.saleChannel,
          input.invoiceDate,
          input.totalAmount,
          input.createdBy,
          input.notes,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'sales_invoices', mapInvoice);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales invoice');
    }
  }

  async findInvoiceById(id: string, client?: PoolClient): Promise<SalesInvoiceRecord | null> {
    const result = await this.runQuery<SalesInvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM sales_invoices WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapInvoice(row);
  }

  async lockInvoiceForUpdate(id: string, client: PoolClient): Promise<SalesInvoiceRecord | null> {
    const result = await this.runQuery<SalesInvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM sales_invoices WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapInvoice(row);
  }

  async markInvoicePosted(id: string, client: PoolClient): Promise<SalesInvoiceRecord> {
    try {
      const result = await this.runQuery<SalesInvoiceRow>(
        `UPDATE sales_invoices
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${INVOICE_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Sales invoice is not in DRAFT status', {
          salesInvoiceId: id,
        });
      }
      return mapInvoice(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales invoice');
    }
  }

  async updateTotalCogs(
    id: string,
    totalCogs: string,
    client: PoolClient,
  ): Promise<SalesInvoiceRecord> {
    try {
      const result = await this.runQuery<SalesInvoiceRow>(
        `UPDATE sales_invoices SET total_cogs = $2 WHERE id = $1 RETURNING ${INVOICE_COLUMNS}`,
        [id, totalCogs],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('sales_invoices UPDATE returned no row');
      }
      return mapInvoice(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales invoice');
    }
  }

  async insertInvoiceLine(
    input: NewSalesInvoiceLine,
    client?: PoolClient,
  ): Promise<SalesInvoiceLineRecord> {
    try {
      const result = await this.runQuery<SalesInvoiceLineRow>(
        `INSERT INTO sales_invoice_items
           (sales_invoice_id, item_id, item_uom_id, entered_qty, base_qty,
            unit_sell_price, line_total, line_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${INVOICE_LINE_COLUMNS}`,
        [
          input.salesInvoiceId,
          input.itemId,
          input.itemUomId,
          input.enteredQty,
          input.baseQty,
          input.unitSellPrice,
          input.lineTotal,
          input.lineNo,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'sales_invoice_items', mapInvoiceLine);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales invoice line');
    }
  }

  async listInvoiceLines(
    invoiceId: string,
    client?: PoolClient,
  ): Promise<SalesInvoiceLineRecord[]> {
    const result = await this.runQuery<SalesInvoiceLineRow>(
      `SELECT ${INVOICE_LINE_COLUMNS}
         FROM sales_invoice_items
        WHERE sales_invoice_id = $1
        ORDER BY line_no`,
      [invoiceId],
      client,
    );
    return result.rows.map(mapInvoiceLine);
  }

  async insertItemBatch(
    input: NewSalesInvoiceItemBatch,
    client: PoolClient,
  ): Promise<SalesInvoiceItemBatchRecord> {
    try {
      const result = await this.runQuery<SalesItemBatchRow>(
        `INSERT INTO sales_invoice_item_batches
           (sales_invoice_item_id, batch_id, deducted_base_qty, unit_cost_price, line_cogs)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${ITEM_BATCH_COLUMNS}`,
        [
          input.salesInvoiceItemId,
          input.batchId,
          input.deductedBaseQty,
          input.unitCostPrice,
          input.lineCogs,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'sales_invoice_item_batches', mapItemBatch);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales invoice item batch');
    }
  }

  async listItemBatchesByInvoice(
    invoiceId: string,
    client?: PoolClient,
  ): Promise<SalesInvoiceItemBatchRecord[]> {
    const result = await this.runQuery<SalesItemBatchRow>(
      `SELECT sib.id, sib.sales_invoice_item_id, sib.batch_id, sib.deducted_base_qty,
              sib.unit_cost_price, sib.line_cogs, sib.created_at
         FROM sales_invoice_item_batches sib
         JOIN sales_invoice_items sii ON sii.id = sib.sales_invoice_item_id
        WHERE sii.sales_invoice_id = $1
        ORDER BY sii.line_no, sib.created_at, sib.id`,
      [invoiceId],
      client,
    );
    return result.rows.map(mapItemBatch);
  }

  async findItemBatchDetailById(
    id: string,
    client?: PoolClient,
  ): Promise<SalesAllocationDetail | null> {
    const result = await this.runQuery<SalesAllocationDetailRow>(
      `SELECT sib.id, sib.sales_invoice_item_id, sib.batch_id, sib.deducted_base_qty,
              sib.unit_cost_price, sib.line_cogs, sib.created_at,
              sii.item_id, sii.sales_invoice_id, sii.base_qty AS sales_invoice_item_base_qty,
              sii.line_total AS sales_invoice_item_line_total
         FROM sales_invoice_item_batches sib
         JOIN sales_invoice_items sii ON sii.id = sib.sales_invoice_item_id
        WHERE sib.id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapAllocationDetail(row);
  }

  async insertReturn(input: NewSalesReturn, client?: PoolClient): Promise<SalesReturnRecord> {
    try {
      const result = await this.runQuery<SalesReturnRow>(
        `INSERT INTO sales_returns
           (sales_invoice_id, return_date, total_amount, created_by, notes)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${RETURN_COLUMNS}`,
        [input.salesInvoiceId, input.returnDate, input.totalAmount, input.createdBy, input.notes],
        client,
      );
      return this.requireRow(result.rows[0], 'sales_returns', mapReturn);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales return');
    }
  }

  async findReturnById(id: string, client?: PoolClient): Promise<SalesReturnRecord | null> {
    const result = await this.runQuery<SalesReturnRow>(
      `SELECT ${RETURN_COLUMNS} FROM sales_returns WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapReturn(row);
  }

  async lockReturnForUpdate(id: string, client: PoolClient): Promise<SalesReturnRecord | null> {
    const result = await this.runQuery<SalesReturnRow>(
      `SELECT ${RETURN_COLUMNS} FROM sales_returns WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapReturn(row);
  }

  async markReturnPosted(id: string, client: PoolClient): Promise<SalesReturnRecord> {
    try {
      const result = await this.runQuery<SalesReturnRow>(
        `UPDATE sales_returns
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${RETURN_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Sales return is not in DRAFT status', {
          salesReturnId: id,
        });
      }
      return mapReturn(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales return');
    }
  }

  async insertReturnLine(
    input: NewSalesReturnLine,
    client?: PoolClient,
  ): Promise<SalesReturnLineRecord> {
    try {
      const result = await this.runQuery<SalesReturnLineRow>(
        `INSERT INTO sales_return_items
           (sales_return_id, sales_invoice_item_batch_id, base_qty, line_total, line_no)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${RETURN_LINE_COLUMNS}`,
        [
          input.salesReturnId,
          input.salesInvoiceItemBatchId,
          input.baseQty,
          input.lineTotal,
          input.lineNo,
        ],
        client,
      );
      return this.requireRow(result.rows[0], 'sales_return_items', mapReturnLine);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales return line');
    }
  }

  async listReturnLines(returnId: string, client?: PoolClient): Promise<SalesReturnLineRecord[]> {
    const result = await this.runQuery<SalesReturnLineRow>(
      `SELECT ${RETURN_LINE_COLUMNS}
         FROM sales_return_items
        WHERE sales_return_id = $1
        ORDER BY line_no`,
      [returnId],
      client,
    );
    return result.rows.map(mapReturnLine);
  }

  async sumPostedReturnedBaseQty(
    salesInvoiceItemBatchId: string,
    client?: PoolClient,
  ): Promise<string> {
    const result = await this.runQuery<TotalRow>(
      `SELECT COALESCE(SUM(sri.base_qty), 0)::text AS total
         FROM sales_return_items sri
         JOIN sales_returns sr ON sr.id = sri.sales_return_id
        WHERE sri.sales_invoice_item_batch_id = $1
          AND sr.status = 'POSTED'`,
      [salesInvoiceItemBatchId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? '0' : row.total;
  }

  async updatePaidAmount(
    invoiceId: string,
    paidAmount: string,
    client: PoolClient,
  ): Promise<SalesInvoiceRecord> {
    try {
      const result = await this.runQuery<SalesInvoiceRow>(
        `UPDATE sales_invoices SET paid_amount = $2 WHERE id = $1 RETURNING ${INVOICE_COLUMNS}`,
        [invoiceId, paidAmount],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('sales_invoices UPDATE returned no row');
      }
      return mapInvoice(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Sales invoice');
    }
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

  async listInvoicePaidAmounts(client?: PoolClient): Promise<InvoicePaidAmountRecord[]> {
    const result = await this.runQuery<InvoicePaidAmountRow>(
      `SELECT id::text AS id, paid_amount::text AS paid_amount
         FROM sales_invoices
        ORDER BY id`,
      [],
      client,
    );
    return result.rows.map((row) => ({ id: row.id, paidAmount: row.paid_amount }));
  }

  async listInvoiceCogsReconciliation(
    client?: PoolClient,
  ): Promise<SalesInvoiceCogsReconciliation[]> {
    const result = await this.runQuery<InvoiceCogsReconciliationRow>(
      `SELECT si.id::text AS id,
              si.total_cogs::text AS total_cogs,
              COALESCE(SUM(siib.line_cogs), 0)::text AS computed_cogs
         FROM sales_invoices si
         LEFT JOIN sales_invoice_items sii ON sii.sales_invoice_id = si.id
         LEFT JOIN sales_invoice_item_batches siib ON siib.sales_invoice_item_id = sii.id
        GROUP BY si.id, si.total_cogs
        ORDER BY si.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      id: row.id,
      totalCogs: row.total_cogs,
      computedCogs: row.computed_cogs,
    }));
  }

  async listPostedPartyBalanceImpacts(
    client?: PoolClient,
  ): Promise<Array<{ partyId: string; delta: string }>> {
    const result = await this.runQuery<PartyBalanceImpactRow>(
      `SELECT party_id, SUM(delta)::text AS delta
         FROM (
           SELECT customer_id::text AS party_id, total_amount AS delta
             FROM sales_invoices
            WHERE status = 'POSTED'
              AND customer_id IS NOT NULL
           UNION ALL
           SELECT si.customer_id::text AS party_id, -sr.total_amount AS delta
             FROM sales_returns sr
             JOIN sales_invoices si ON si.id = sr.sales_invoice_id
            WHERE sr.status = 'POSTED'
              AND si.customer_id IS NOT NULL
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
