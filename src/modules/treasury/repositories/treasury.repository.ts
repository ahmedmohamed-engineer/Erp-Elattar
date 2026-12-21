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
  DocumentStatus,
  TreasuryAccountReconciliation,
  TreasuryDocumentReconciliation,
  TreasuryOrphanTransaction,
  ExpenseRecord,
  FinancialAccountRecord,
  FinancialAccountType,
  PaymentAllocationRecord,
  PaymentDirection,
  PaymentInvoiceType,
  PaymentRecord,
  TreasuryRefType,
  TreasuryTransactionRecord,
  TreasuryTxnType,
} from '../treasury.types';

export interface NewFinancialAccount {
  code: string;
  nameAr: string;
  type: FinancialAccountType;
}

export interface NewPayment {
  direction: PaymentDirection;
  partyId: string | null;
  accountId: string;
  amount: string;
  paymentDate: string;
  createdBy: string;
  notes: string | null;
  reversesPaymentId?: string | null;
}

export interface NewPaymentAllocation {
  paymentId: string;
  invoiceType: PaymentInvoiceType;
  invoiceId: string;
  allocatedAmount: string;
  reversesAllocationId?: string | null;
}

export interface NewExpense {
  accountId: string;
  category: string;
  amount: string;
  expenseDate: string;
  createdBy: string;
  notes: string | null;
  reversesExpenseId?: string | null;
}

export interface NewTreasuryTransaction {
  accountId: string;
  txnType: TreasuryTxnType;
  amountSigned: string;
  balanceAfter: string;
  refType: TreasuryRefType;
  refId: string | null;
  createdBy: string;
  sourceLineId: string | null;
  reversesTransactionId: string | null;
}

interface FinancialAccountRow extends QueryResultRow {
  id: string;
  code: string;
  name_ar: string;
  type: FinancialAccountType;
  currency: string;
  current_balance: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface PaymentRow extends QueryResultRow {
  id: string;
  doc_no: string;
  direction: PaymentDirection;
  party_id: string | null;
  account_id: string;
  amount: string;
  payment_date: Date | string;
  status: DocumentStatus;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  reverses_payment_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface PaymentAllocationRow extends QueryResultRow {
  id: string;
  payment_id: string;
  invoice_type: PaymentInvoiceType;
  invoice_id: string;
  allocated_amount: string;
  reverses_allocation_id: string | null;
  created_at: Date;
}

interface ExpenseRow extends QueryResultRow {
  id: string;
  doc_no: string;
  account_id: string;
  category: string;
  amount: string;
  expense_date: Date | string;
  status: DocumentStatus;
  created_by: string;
  posted_at: Date | null;
  notes: string | null;
  reverses_expense_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface TreasuryTransactionRow extends QueryResultRow {
  id: string;
  account_id: string;
  txn_type: TreasuryTxnType;
  amount_signed: string;
  balance_after: string;
  ref_type: TreasuryRefType;
  ref_id: string | null;
  created_by: string;
  source_line_id: string | null;
  reverses_transaction_id: string | null;
  created_at: Date;
}

interface TreasuryAccountReconciliationRow extends QueryResultRow {
  id: string;
  code: string;
  current_balance: string;
  ledger_total: string;
  latest_balance_after: string | null;
}

interface TreasuryDocumentReconciliationRow extends QueryResultRow {
  document_type: 'PAYMENT' | 'EXPENSE';
  id: string;
  doc_no: string;
  status: DocumentStatus;
  account_id: string;
  amount: string;
  direction: PaymentDirection | null;
  transaction_count: number;
  transaction_id: string | null;
  transaction_account_id: string | null;
  transaction_amount_signed: string | null;
}

interface TreasuryOrphanTransactionRow extends QueryResultRow {
  id: string;
  ref_type: TreasuryRefType;
  ref_id: string | null;
}

interface AllocationTotalRow extends QueryResultRow {
  invoice_type: PaymentInvoiceType;
  invoice_id: string;
  net_amount: string;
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

const ACCOUNT_COLUMNS = `id, code, name_ar, type, currency, current_balance,
       is_active, created_at, updated_at`;

const PAYMENT_COLUMNS = `id, doc_no, direction, party_id, account_id, amount, payment_date,
       status, created_by, posted_at, notes, reverses_payment_id, created_at, updated_at`;

const EXPENSE_COLUMNS = `id, doc_no, account_id, category, amount, expense_date,
       status, created_by, posted_at, notes, reverses_expense_id, created_at, updated_at`;

const TREASURY_TXN_COLUMNS = `id::text AS id, account_id, txn_type, amount_signed, balance_after,
       ref_type, ref_id, created_by, source_line_id,
       reverses_transaction_id::text AS reverses_transaction_id, created_at`;

function mapAccount(row: FinancialAccountRow): FinancialAccountRecord {
  return {
    id: row.id,
    code: row.code,
    nameAr: row.name_ar,
    type: row.type,
    currency: row.currency,
    currentBalance: row.current_balance,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPayment(row: PaymentRow): PaymentRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    direction: row.direction,
    partyId: row.party_id,
    accountId: row.account_id,
    amount: row.amount,
    paymentDate: toIsoDate(row.payment_date),
    status: row.status,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    reversesPaymentId: row.reverses_payment_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAllocation(row: PaymentAllocationRow): PaymentAllocationRecord {
  return {
    id: row.id,
    paymentId: row.payment_id,
    invoiceType: row.invoice_type,
    invoiceId: row.invoice_id,
    allocatedAmount: row.allocated_amount,
    reversesAllocationId: row.reverses_allocation_id,
    createdAt: row.created_at,
  };
}

function mapExpense(row: ExpenseRow): ExpenseRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    accountId: row.account_id,
    category: row.category,
    amount: row.amount,
    expenseDate: toIsoDate(row.expense_date),
    status: row.status,
    createdBy: row.created_by,
    postedAt: row.posted_at,
    notes: row.notes,
    reversesExpenseId: row.reverses_expense_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTreasuryTransaction(row: TreasuryTransactionRow): TreasuryTransactionRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    txnType: row.txn_type,
    amountSigned: row.amount_signed,
    balanceAfter: row.balance_after,
    refType: row.ref_type,
    refId: row.ref_id,
    createdBy: row.created_by,
    sourceLineId: row.source_line_id,
    reversesTransactionId: row.reverses_transaction_id,
    createdAt: row.created_at,
  };
}

@Injectable()
export class TreasuryRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findAccountById(id: string, client?: PoolClient): Promise<FinancialAccountRecord | null> {
    const result = await this.runQuery<FinancialAccountRow>(
      `SELECT ${ACCOUNT_COLUMNS} FROM financial_accounts WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapAccount(row);
  }

  async listAccounts(client?: PoolClient): Promise<FinancialAccountRecord[]> {
    const result = await this.runQuery<FinancialAccountRow>(
      `SELECT ${ACCOUNT_COLUMNS} FROM financial_accounts ORDER BY code`,
      [],
      client,
    );
    return result.rows.map(mapAccount);
  }

  async insertAccount(
    input: NewFinancialAccount,
    client?: PoolClient,
  ): Promise<FinancialAccountRecord> {
    try {
      const result = await this.runQuery<FinancialAccountRow>(
        `INSERT INTO financial_accounts (code, name_ar, type)
         VALUES ($1, $2, $3)
         RETURNING ${ACCOUNT_COLUMNS}`,
        [input.code, input.nameAr, input.type],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('financial_accounts INSERT returned no row');
      }
      return mapAccount(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Financial account');
    }
  }

  async lockAccountForUpdate(
    id: string,
    client: PoolClient,
  ): Promise<FinancialAccountRecord | null> {
    const result = await this.runQuery<FinancialAccountRow>(
      `SELECT ${ACCOUNT_COLUMNS} FROM financial_accounts WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapAccount(row);
  }

  async findPaymentReversalId(paymentId: string, client?: PoolClient): Promise<string | null> {
    const result = await this.runQuery<{ id: string }>(
      `SELECT id FROM payments WHERE reverses_payment_id = $1 LIMIT 1`,
      [paymentId],
      client,
    );
    return result.rows[0]?.id ?? null;
  }

  async findExpenseReversalId(expenseId: string, client?: PoolClient): Promise<string | null> {
    const result = await this.runQuery<{ id: string }>(
      `SELECT id FROM expenses WHERE reverses_expense_id = $1 LIMIT 1`,
      [expenseId],
      client,
    );
    return result.rows[0]?.id ?? null;
  }

  async findTreasuryTransactionByRef(
    refType: TreasuryRefType,
    refId: string,
    client?: PoolClient,
  ): Promise<TreasuryTransactionRecord | null> {
    const result = await this.runQuery<TreasuryTransactionRow>(
      `SELECT ${TREASURY_TXN_COLUMNS}
         FROM treasury_transactions
        WHERE ref_type = $1
          AND ref_id = $2
          AND reverses_transaction_id IS NULL
        LIMIT 1`,
      [refType, refId],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapTreasuryTransaction(row);
  }

  async findPaymentById(id: string, client?: PoolClient): Promise<PaymentRecord | null> {
    const result = await this.runQuery<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapPayment(row);
  }

  async lockPaymentForUpdate(id: string, client: PoolClient): Promise<PaymentRecord | null> {
    const result = await this.runQuery<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapPayment(row);
  }

  async insertPayment(input: NewPayment, client?: PoolClient): Promise<PaymentRecord> {
    try {
      const result = await this.runQuery<PaymentRow>(
        `INSERT INTO payments
           (direction, party_id, account_id, amount, payment_date, created_by, notes,
            reverses_payment_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${PAYMENT_COLUMNS}`,
        [
          input.direction,
          input.partyId,
          input.accountId,
          input.amount,
          input.paymentDate,
          input.createdBy,
          input.notes,
          input.reversesPaymentId ?? null,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('payments INSERT returned no row');
      }
      return mapPayment(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Payment');
    }
  }

  async markPaymentPosted(id: string, client: PoolClient): Promise<PaymentRecord> {
    try {
      const result = await this.runQuery<PaymentRow>(
        `UPDATE payments
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${PAYMENT_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Payment is not in DRAFT status', { paymentId: id });
      }
      return mapPayment(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Payment');
    }
  }

  async insertPaymentAllocation(
    input: NewPaymentAllocation,
    client?: PoolClient,
  ): Promise<PaymentAllocationRecord> {
    try {
      const result = await this.runQuery<PaymentAllocationRow>(
        `INSERT INTO payment_allocations
           (payment_id, invoice_type, invoice_id, allocated_amount, reverses_allocation_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, payment_id, invoice_type, invoice_id, allocated_amount,
                   reverses_allocation_id, created_at`,
        [
          input.paymentId,
          input.invoiceType,
          input.invoiceId,
          input.allocatedAmount,
          input.reversesAllocationId ?? null,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('payment_allocations INSERT returned no row');
      }
      return mapAllocation(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Payment allocation');
    }
  }

  async listAllocationsByPaymentId(
    paymentId: string,
    client?: PoolClient,
  ): Promise<PaymentAllocationRecord[]> {
    const result = await this.runQuery<PaymentAllocationRow>(
      `SELECT id, payment_id, invoice_type, invoice_id, allocated_amount,
              reverses_allocation_id, created_at
         FROM payment_allocations
        WHERE payment_id = $1
        ORDER BY created_at, id`,
      [paymentId],
      client,
    );
    return result.rows.map(mapAllocation);
  }

  async findExpenseById(id: string, client?: PoolClient): Promise<ExpenseRecord | null> {
    const result = await this.runQuery<ExpenseRow>(
      `SELECT ${EXPENSE_COLUMNS} FROM expenses WHERE id = $1`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapExpense(row);
  }

  async lockExpenseForUpdate(id: string, client: PoolClient): Promise<ExpenseRecord | null> {
    const result = await this.runQuery<ExpenseRow>(
      `SELECT ${EXPENSE_COLUMNS} FROM expenses WHERE id = $1 FOR UPDATE`,
      [id],
      client,
    );
    const row = result.rows[0];
    return row === undefined ? null : mapExpense(row);
  }

  async insertExpense(input: NewExpense, client?: PoolClient): Promise<ExpenseRecord> {
    try {
      const result = await this.runQuery<ExpenseRow>(
        `INSERT INTO expenses
           (account_id, category, amount, expense_date, created_by, notes,
            reverses_expense_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${EXPENSE_COLUMNS}`,
        [
          input.accountId,
          input.category,
          input.amount,
          input.expenseDate,
          input.createdBy,
          input.notes,
          input.reversesExpenseId ?? null,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('expenses INSERT returned no row');
      }
      return mapExpense(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Expense');
    }
  }

  async markExpensePosted(id: string, client: PoolClient): Promise<ExpenseRecord> {
    try {
      const result = await this.runQuery<ExpenseRow>(
        `UPDATE expenses
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1 AND status = 'DRAFT'
          RETURNING ${EXPENSE_COLUMNS}`,
        [id],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainValidationException('Expense is not in DRAFT status', { expenseId: id });
      }
      return mapExpense(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Expense');
    }
  }

  async insertTreasuryTransaction(
    input: NewTreasuryTransaction,
    client: PoolClient,
  ): Promise<TreasuryTransactionRecord> {
    try {
      const result = await this.runQuery<TreasuryTransactionRow>(
        `INSERT INTO treasury_transactions
           (account_id, txn_type, amount_signed, balance_after, ref_type, ref_id,
            created_by, source_line_id, reverses_transaction_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${TREASURY_TXN_COLUMNS}`,
        [
          input.accountId,
          input.txnType,
          input.amountSigned,
          input.balanceAfter,
          input.refType,
          input.refId,
          input.createdBy,
          input.sourceLineId,
          input.reversesTransactionId,
        ],
        client,
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('treasury_transactions INSERT returned no row');
      }
      return mapTreasuryTransaction(row);
    } catch (error: unknown) {
      this.rethrowMapped(error, 'Treasury transaction');
    }
  }

  async listTreasuryTransactions(
    accountId: string | undefined,
    client?: PoolClient,
  ): Promise<TreasuryTransactionRecord[]> {
    const result = await this.runQuery<TreasuryTransactionRow>(
      `SELECT ${TREASURY_TXN_COLUMNS}
         FROM treasury_transactions
        WHERE ($1::uuid IS NULL OR account_id = $1)
        ORDER BY created_at DESC, id DESC`,
      [accountId ?? null],
      client,
    );
    return result.rows.map(mapTreasuryTransaction);
  }

  async listAccountReconciliation(client?: PoolClient): Promise<TreasuryAccountReconciliation[]> {
    const result = await this.runQuery<TreasuryAccountReconciliationRow>(
      `SELECT a.id::text AS id,
              a.code,
              a.current_balance::text AS current_balance,
              COALESCE((
                SELECT SUM(t.amount_signed)
                  FROM treasury_transactions t
                 WHERE t.account_id = a.id
              ), 0)::text AS ledger_total,
              (
                SELECT t.balance_after::text
                  FROM treasury_transactions t
                 WHERE t.account_id = a.id
                 ORDER BY t.created_at DESC, t.id DESC
                 LIMIT 1
              ) AS latest_balance_after
         FROM financial_accounts a
        ORDER BY a.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      id: row.id,
      code: row.code,
      currentBalance: row.current_balance,
      ledgerTotal: row.ledger_total,
      latestBalanceAfter: row.latest_balance_after,
    }));
  }

  async listDocumentReconciliation(client?: PoolClient): Promise<TreasuryDocumentReconciliation[]> {
    const result = await this.runQuery<TreasuryDocumentReconciliationRow>(
      `SELECT d.document_type,
              d.id,
              d.doc_no,
              d.status,
              d.account_id,
              d.amount,
              d.direction,
              c.transaction_count,
              t.id AS transaction_id,
              t.account_id AS transaction_account_id,
              t.amount_signed AS transaction_amount_signed
         FROM (
           SELECT 'PAYMENT'::text AS document_type,
                  p.id::text AS id,
                  p.doc_no,
                  p.status::text AS status,
                  p.account_id::text AS account_id,
                  p.amount::text AS amount,
                  p.direction::text AS direction
             FROM payments p
           UNION ALL
           SELECT 'EXPENSE'::text AS document_type,
                  e.id::text AS id,
                  e.doc_no,
                  e.status::text AS status,
                  e.account_id::text AS account_id,
                  e.amount::text AS amount,
                  NULL::text AS direction
             FROM expenses e
         ) d
         LEFT JOIN LATERAL (
           SELECT COUNT(*)::int AS transaction_count
             FROM treasury_transactions count_t
            WHERE count_t.ref_type::text = d.document_type
              AND count_t.ref_id::text = d.id
         ) c ON true
         LEFT JOIN LATERAL (
           SELECT txn.id::text AS id,
                  txn.account_id::text AS account_id,
                  txn.amount_signed::text AS amount_signed
             FROM treasury_transactions txn
            WHERE txn.ref_type::text = d.document_type
              AND txn.ref_id::text = d.id
            ORDER BY txn.id
            LIMIT 1
         ) t ON true
        ORDER BY d.document_type, d.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      documentType: row.document_type,
      id: row.id,
      docNo: row.doc_no,
      status: row.status,
      accountId: row.account_id,
      amount: row.amount,
      direction: row.direction,
      transactionCount: row.transaction_count,
      transactionId: row.transaction_id,
      transactionAccountId: row.transaction_account_id,
      transactionAmountSigned: row.transaction_amount_signed,
    }));
  }

  async listOrphanTreasuryTransactions(client?: PoolClient): Promise<TreasuryOrphanTransaction[]> {
    const result = await this.runQuery<TreasuryOrphanTransactionRow>(
      `SELECT t.id::text AS id, t.ref_type::text AS ref_type, t.ref_id::text AS ref_id
         FROM treasury_transactions t
        WHERE (t.ref_type = 'PAYMENT' AND NOT EXISTS (
                 SELECT 1 FROM payments p WHERE p.id = t.ref_id
               ))
           OR (t.ref_type = 'EXPENSE' AND NOT EXISTS (
                 SELECT 1 FROM expenses e WHERE e.id = t.ref_id
               ))
        ORDER BY t.id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      id: row.id,
      refType: row.ref_type,
      refId: row.ref_id,
    }));
  }

  async listEffectiveAllocationTotals(
    client?: PoolClient,
  ): Promise<Array<{ invoiceType: PaymentInvoiceType; invoiceId: string; netAmount: string }>> {
    const result = await this.runQuery<AllocationTotalRow>(
      `SELECT invoice_type::text AS invoice_type,
              invoice_id::text AS invoice_id,
              COALESCE(SUM(
                CASE WHEN reverses_allocation_id IS NULL
                     THEN allocated_amount
                     ELSE -allocated_amount
                END
              ), 0)::text AS net_amount
         FROM payment_allocations
        GROUP BY invoice_type, invoice_id
        ORDER BY invoice_type, invoice_id`,
      [],
      client,
    );
    return result.rows.map((row) => ({
      invoiceType: row.invoice_type,
      invoiceId: row.invoice_id,
      netAmount: row.net_amount,
    }));
  }

  async listPostedPartyPaymentImpacts(
    client?: PoolClient,
  ): Promise<Array<{ partyId: string; delta: string }>> {
    const result = await this.runQuery<PartyBalanceImpactRow>(
      `SELECT party_id::text AS party_id,
              COALESCE(SUM(
                CASE WHEN direction = 'IN' THEN -amount ELSE amount END
              ), 0)::text AS delta
         FROM payments
        WHERE status = 'POSTED'
          AND party_id IS NOT NULL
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
        case '0A000':
          throw new DomainValidationException(`${resource}: operation is reserved or unsupported`, {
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
