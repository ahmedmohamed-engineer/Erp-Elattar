import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { PartyBalanceImpact } from '../../../common/reconciliation/reconciliation.types';
import { DatabaseService } from '../../../database/database.service';
import type {
  OpeningBalancePartyLineRecord,
  OpeningBalanceRecord,
  OpeningBalanceStockLineRecord,
  OpeningBalanceTreasuryLineRecord,
  OpeningBalanceTreasuryOrphanRow,
  OpeningBalanceTreasuryReconciliationRow,
  OpeningPartyDirection,
  OpeningTreasuryDirection,
} from '../opening-balances.types';

export interface NewOpeningBalance {
  effectiveDate: string;
  status: 'POSTED';
  createdBy: string;
  notes: string | null;
  reversesOpeningBalanceId?: string | null;
}

export interface NewOpeningBalanceStockLine {
  id: string;
  openingBalanceId: string;
  lineNo: number;
  warehouseId: string;
  itemId: string;
  batchId: string;
  uomId: string;
  enteredQty: string;
  baseQty: string;
  unitCost: string;
  movementId: string;
  reversesLineId?: string | null;
}

export interface NewOpeningBalancePartyLine {
  id: string;
  openingBalanceId: string;
  lineNo: number;
  partyId: string;
  direction: OpeningPartyDirection;
  amount: string;
  reversesLineId?: string | null;
}

export interface NewOpeningBalanceTreasuryLine {
  id: string;
  openingBalanceId: string;
  lineNo: number;
  accountId: string;
  direction: OpeningTreasuryDirection;
  amount: string;
  transactionId: string;
  reversesLineId?: string | null;
}

interface OpeningBalanceRow extends QueryResultRow {
  id: string;
  doc_no: string;
  effective_date: Date | string;
  status: 'POSTED';
  created_by: string;
  posted_at: Date;
  notes: string | null;
  reverses_opening_balance_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface OpeningBalanceStockLineRow extends QueryResultRow {
  id: string;
  opening_balance_id: string;
  line_no: number;
  warehouse_id: string;
  item_id: string;
  batch_id: string;
  uom_id: string;
  entered_qty: string;
  base_qty: string;
  unit_cost: string;
  movement_id: string;
  reverses_line_id: string | null;
  created_at: Date;
}

interface OpeningBalancePartyLineRow extends QueryResultRow {
  id: string;
  opening_balance_id: string;
  line_no: number;
  party_id: string;
  direction: OpeningPartyDirection;
  amount: string;
  reverses_line_id: string | null;
  created_at: Date;
}

interface OpeningBalanceTreasuryLineRow extends QueryResultRow {
  id: string;
  opening_balance_id: string;
  line_no: number;
  account_id: string;
  direction: OpeningTreasuryDirection;
  amount: string;
  transaction_id: string;
  reverses_line_id: string | null;
  created_at: Date;
}

interface OpeningBalanceTreasuryReconciliationDbRow extends QueryResultRow {
  line_id: string;
  opening_balance_id: string;
  line_no: number;
  account_id: string;
  direction: OpeningTreasuryDirection;
  amount: string;
  transaction_id: string;
  transaction_ref_type: string;
  transaction_ref_id: string | null;
  transaction_account_id: string;
  transaction_amount_signed: string;
  transaction_source_line_id: string | null;
  transaction_txn_type: string;
  transaction_reverses_id: string | null;
}

interface OpeningBalanceTreasuryOrphanDbRow extends QueryResultRow {
  transaction_id: string;
  ref_id: string | null;
  source_line_id: string | null;
}

interface PartyBalanceImpactRow extends QueryResultRow {
  party_id: string;
  delta: string;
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

const OPENING_BALANCE_COLUMNS = `id, doc_no, effective_date, status, created_by, posted_at,
       notes, reverses_opening_balance_id, created_at, updated_at`;

const STOCK_LINE_COLUMNS = `id, opening_balance_id, line_no, warehouse_id, item_id, batch_id,
       uom_id, entered_qty, base_qty, unit_cost, movement_id::text AS movement_id,
       reverses_line_id, created_at`;

const PARTY_LINE_COLUMNS = `id, opening_balance_id, line_no, party_id, direction, amount,
       reverses_line_id, created_at`;

const TREASURY_LINE_COLUMNS = `id, opening_balance_id, line_no, account_id, direction, amount,
       transaction_id::text AS transaction_id, reverses_line_id, created_at`;

function mapOpeningBalance(row: OpeningBalanceRow): OpeningBalanceRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    effectiveDate: toIsoDate(row.effective_date),
    status: row.status,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    reversesOpeningBalanceId: row.reverses_opening_balance_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStockLine(row: OpeningBalanceStockLineRow): OpeningBalanceStockLineRecord {
  return {
    id: row.id,
    openingBalanceId: row.opening_balance_id,
    lineNo: row.line_no,
    warehouseId: row.warehouse_id,
    itemId: row.item_id,
    batchId: row.batch_id,
    uomId: row.uom_id,
    enteredQty: row.entered_qty,
    baseQty: row.base_qty,
    unitCost: row.unit_cost,
    movementId: row.movement_id,
    reversesLineId: row.reverses_line_id,
    createdAt: row.created_at,
  };
}

function mapPartyLine(row: OpeningBalancePartyLineRow): OpeningBalancePartyLineRecord {
  return {
    id: row.id,
    openingBalanceId: row.opening_balance_id,
    lineNo: row.line_no,
    partyId: row.party_id,
    direction: row.direction,
    amount: row.amount,
    reversesLineId: row.reverses_line_id,
    createdAt: row.created_at,
  };
}

function mapTreasuryLine(row: OpeningBalanceTreasuryLineRow): OpeningBalanceTreasuryLineRecord {
  return {
    id: row.id,
    openingBalanceId: row.opening_balance_id,
    lineNo: row.line_no,
    accountId: row.account_id,
    direction: row.direction,
    amount: row.amount,
    transactionId: row.transaction_id,
    reversesLineId: row.reverses_line_id,
    createdAt: row.created_at,
  };
}

@Injectable()
export class OpeningBalancesRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async insertOpeningBalance(
    input: NewOpeningBalance,
    client: PoolClient,
  ): Promise<OpeningBalanceRecord> {
    const result = await this.runQuery<OpeningBalanceRow>(
      `INSERT INTO opening_balances
         (effective_date, status, created_by, notes, reverses_opening_balance_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${OPENING_BALANCE_COLUMNS}`,
      [
        input.effectiveDate,
        input.status,
        input.createdBy,
        input.notes,
        input.reversesOpeningBalanceId ?? null,
      ],
      client,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('opening_balances INSERT returned no row');
    }
    return mapOpeningBalance(row);
  }

  async findById(id: string, client?: PoolClient): Promise<OpeningBalanceRecord | null> {
    const result = await this.runQuery<OpeningBalanceRow>(
      `SELECT ${OPENING_BALANCE_COLUMNS} FROM opening_balances WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapOpeningBalance(row);
  }

  async lockById(id: string, client: PoolClient): Promise<OpeningBalanceRecord | null> {
    const result = await this.runQuery<OpeningBalanceRow>(
      `SELECT ${OPENING_BALANCE_COLUMNS} FROM opening_balances WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapOpeningBalance(row);
  }

  async findReversalId(
    originalOpeningBalanceId: string,
    client?: PoolClient,
  ): Promise<string | null> {
    const result = await this.runQuery<{ id: string }>(
      `SELECT id FROM opening_balances
        WHERE reverses_opening_balance_id = $1
        LIMIT 1`,
      [originalOpeningBalanceId],
      client,
    );
    return result.rows[0]?.id ?? null;
  }

  async insertStockLine(
    input: NewOpeningBalanceStockLine,
    client: PoolClient,
  ): Promise<OpeningBalanceStockLineRecord> {
    const result = await this.runQuery<OpeningBalanceStockLineRow>(
      `INSERT INTO opening_balance_stock_lines
         (id, opening_balance_id, line_no, warehouse_id, item_id, batch_id, uom_id,
          entered_qty, base_qty, unit_cost, movement_id, reverses_line_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING ${STOCK_LINE_COLUMNS}`,
      [
        input.id,
        input.openingBalanceId,
        input.lineNo,
        input.warehouseId,
        input.itemId,
        input.batchId,
        input.uomId,
        input.enteredQty,
        input.baseQty,
        input.unitCost,
        input.movementId,
        input.reversesLineId ?? null,
      ],
      client,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('opening_balance_stock_lines INSERT returned no row');
    }
    return mapStockLine(row);
  }

  async insertPartyLine(
    input: NewOpeningBalancePartyLine,
    client: PoolClient,
  ): Promise<OpeningBalancePartyLineRecord> {
    const result = await this.runQuery<OpeningBalancePartyLineRow>(
      `INSERT INTO opening_balance_party_lines
         (id, opening_balance_id, line_no, party_id, direction, amount, reverses_line_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${PARTY_LINE_COLUMNS}`,
      [
        input.id,
        input.openingBalanceId,
        input.lineNo,
        input.partyId,
        input.direction,
        input.amount,
        input.reversesLineId ?? null,
      ],
      client,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('opening_balance_party_lines INSERT returned no row');
    }
    return mapPartyLine(row);
  }

  async insertTreasuryLine(
    input: NewOpeningBalanceTreasuryLine,
    client: PoolClient,
  ): Promise<OpeningBalanceTreasuryLineRecord> {
    const result = await this.runQuery<OpeningBalanceTreasuryLineRow>(
      `INSERT INTO opening_balance_treasury_lines
         (id, opening_balance_id, line_no, account_id, direction, amount,
          transaction_id, reverses_line_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${TREASURY_LINE_COLUMNS}`,
      [
        input.id,
        input.openingBalanceId,
        input.lineNo,
        input.accountId,
        input.direction,
        input.amount,
        input.transactionId,
        input.reversesLineId ?? null,
      ],
      client,
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('opening_balance_treasury_lines INSERT returned no row');
    }
    return mapTreasuryLine(row);
  }

  async listStockLines(
    openingBalanceId: string,
    client?: PoolClient,
  ): Promise<OpeningBalanceStockLineRecord[]> {
    const result = await this.runQuery<OpeningBalanceStockLineRow>(
      `SELECT ${STOCK_LINE_COLUMNS}
         FROM opening_balance_stock_lines
        WHERE opening_balance_id = $1
        ORDER BY line_no, id`,
      [openingBalanceId],
      client,
    );
    return result.rows.map(mapStockLine);
  }

  async listPartyLines(
    openingBalanceId: string,
    client?: PoolClient,
  ): Promise<OpeningBalancePartyLineRecord[]> {
    const result = await this.runQuery<OpeningBalancePartyLineRow>(
      `SELECT ${PARTY_LINE_COLUMNS}
         FROM opening_balance_party_lines
        WHERE opening_balance_id = $1
        ORDER BY line_no, id`,
      [openingBalanceId],
      client,
    );
    return result.rows.map(mapPartyLine);
  }

  async listTreasuryLines(
    openingBalanceId: string,
    client?: PoolClient,
  ): Promise<OpeningBalanceTreasuryLineRecord[]> {
    const result = await this.runQuery<OpeningBalanceTreasuryLineRow>(
      `SELECT ${TREASURY_LINE_COLUMNS}
         FROM opening_balance_treasury_lines
        WHERE opening_balance_id = $1
        ORDER BY line_no, id`,
      [openingBalanceId],
      client,
    );
    return result.rows.map(mapTreasuryLine);
  }

  async listPostedPartyBalanceImpacts(client?: PoolClient): Promise<PartyBalanceImpact[]> {
    const result = await this.runQuery<PartyBalanceImpactRow>(
      `SELECT l.party_id::text AS party_id,
              COALESCE(SUM(
                CASE WHEN l.direction = 'RECEIVABLE' THEN l.amount ELSE -l.amount END
              ), 0)::text AS delta
         FROM opening_balance_party_lines l
         JOIN opening_balances ob ON ob.id = l.opening_balance_id
        WHERE ob.status = 'POSTED'
        GROUP BY l.party_id
        ORDER BY l.party_id`,
      [],
      client,
    );
    return result.rows.map((row) => ({ partyId: row.party_id, delta: row.delta }));
  }

  async listTreasuryReconciliationRows(
    client?: PoolClient,
  ): Promise<OpeningBalanceTreasuryReconciliationRow[]> {
    const result = await this.runQuery<OpeningBalanceTreasuryReconciliationDbRow>(
      `SELECT l.id::text AS line_id,
              l.opening_balance_id::text AS opening_balance_id,
              l.line_no,
              l.account_id::text AS account_id,
              l.direction::text AS direction,
              l.amount::text AS amount,
              t.id::text AS transaction_id,
              t.ref_type::text AS transaction_ref_type,
              t.ref_id::text AS transaction_ref_id,
              t.account_id::text AS transaction_account_id,
              t.amount_signed::text AS transaction_amount_signed,
              t.source_line_id::text AS transaction_source_line_id,
              t.txn_type::text AS transaction_txn_type,
              t.reverses_transaction_id::text AS transaction_reverses_id
         FROM opening_balance_treasury_lines l
         JOIN opening_balances ob ON ob.id = l.opening_balance_id
         JOIN treasury_transactions t ON t.id = l.transaction_id
        WHERE ob.status = 'POSTED'
        ORDER BY l.opening_balance_id, l.line_no, l.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      lineId: row.line_id,
      openingBalanceId: row.opening_balance_id,
      lineNo: row.line_no,
      accountId: row.account_id,
      direction: row.direction,
      amount: row.amount,
      transactionId: row.transaction_id,
      transactionRefType: row.transaction_ref_type,
      transactionRefId: row.transaction_ref_id,
      transactionAccountId: row.transaction_account_id,
      transactionAmountSigned: row.transaction_amount_signed,
      transactionSourceLineId: row.transaction_source_line_id,
      transactionTxnType: row.transaction_txn_type,
      transactionReversesId: row.transaction_reverses_id,
    }));
  }

  async listTreasuryOrphanRows(client?: PoolClient): Promise<OpeningBalanceTreasuryOrphanRow[]> {
    const result = await this.runQuery<OpeningBalanceTreasuryOrphanDbRow>(
      `SELECT t.id::text AS transaction_id,
              t.ref_id::text AS ref_id,
              t.source_line_id::text AS source_line_id
         FROM treasury_transactions t
        WHERE t.ref_type = 'OPENING_BALANCE'
          AND t.ref_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
              FROM opening_balance_treasury_lines l
             WHERE l.transaction_id = t.id
               AND l.opening_balance_id = t.ref_id
               AND l.id = t.source_line_id
          )
        ORDER BY t.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      transactionId: row.transaction_id,
      refId: row.ref_id,
      sourceLineId: row.source_line_id,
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
