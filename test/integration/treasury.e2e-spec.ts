import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  InsufficientBalanceException,
} from '../../src/common/exceptions/domain-exceptions';
import { DatabaseService } from '../../src/database/database.service';
import { TreasuryService } from '../../src/modules/treasury/services/treasury.service';
import {
  requireRow,
  seedActor,
  seedParty,
  seedPostedSalesInvoiceRef,
  seedWarehouse,
  type SeededActor,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface BalanceRow extends QueryResultRow {
  current_balance: string;
}

interface InvoiceRow extends QueryResultRow {
  paid_amount: string;
}

interface CountRow extends QueryResultRow {
  count: number;
}

interface AllocationRow extends QueryResultRow {
  allocated_amount: string;
  invoice_type: string;
  invoice_id: string;
}

describe('Treasury (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let treasuryService: TreasuryService;
  let actor: SeededActor;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    treasuryService = app.get(TreasuryService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  async function readAccountBalance(accountId: string): Promise<string> {
    const result = await db.query<BalanceRow>(
      'SELECT current_balance FROM financial_accounts WHERE id = $1',
      [accountId],
    );
    return requireRow(result.rows, 'account balance').current_balance;
  }

  async function readPartyBalance(partyId: string): Promise<string> {
    const result = await db.query<BalanceRow>('SELECT current_balance FROM parties WHERE id = $1', [
      partyId,
    ]);
    return requireRow(result.rows, 'party balance').current_balance;
  }

  it('posts an inbound payment updating account and party balances', async () => {
    const customerId = await seedParty(db, { code: 'CUS1', type: 'CUSTOMER' });
    const account = await treasuryService.createFinancialAccount({
      code: 'cash1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '100',
      paymentDate: '2026-01-15',
      createdBy: actor.userId,
    });

    expect(payment).toMatchObject({
      status: 'DRAFT',
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '100.0000',
      paymentDate: '2026-01-15',
    });
    expect(await readAccountBalance(account.id)).toBe('0.0000');

    const result = await treasuryService.postPayment(payment.id);

    expect(result.payment).toMatchObject({
      id: payment.id,
      status: 'POSTED',
    });
    expect(result.payment.postedAt).not.toBeNull();
    expect(result.treasuryTransaction).toMatchObject({
      accountId: account.id,
      txnType: 'CASH_IN',
      amountSigned: '100.0000',
      balanceAfter: '100.0000',
      refType: 'PAYMENT',
      refId: payment.id,
      createdBy: actor.userId,
    });
    expect(await readAccountBalance(account.id)).toBe('100.0000');
    expect(await readPartyBalance(customerId)).toBe('-100.0000');

    const transactions = await treasuryService.listTreasuryTransactions(account.id);
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      id: result.treasuryTransaction.id,
      txnType: 'CASH_IN',
      amountSigned: '100.0000',
    });
  });

  it('posts an outbound payment reducing account balance and supplier payable', async () => {
    const supplierId = await seedParty(db, {
      code: 'SUP1',
      type: 'SUPPLIER',
      currentBalance: '-100.0000',
    });
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const fundingPayment = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '100',
      createdBy: actor.userId,
    });
    await treasuryService.postPayment(fundingPayment.id);

    const payment = await treasuryService.createPayment({
      direction: 'OUT',
      partyId: supplierId,
      accountId: account.id,
      amount: '40',
      createdBy: actor.userId,
    });
    const result = await treasuryService.postPayment(payment.id);

    expect(result.treasuryTransaction).toMatchObject({
      txnType: 'CASH_OUT',
      amountSigned: '-40.0000',
      balanceAfter: '60.0000',
      refType: 'PAYMENT',
      refId: payment.id,
    });
    expect(await readAccountBalance(account.id)).toBe('60.0000');
    expect(await readPartyBalance(supplierId)).toBe('-60.0000');
  });

  it('rejects posting payments and expenses with insufficient balance without side effects', async () => {
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });

    const payment = await treasuryService.createPayment({
      direction: 'OUT',
      accountId: account.id,
      amount: '25',
      createdBy: actor.userId,
    });
    await expect(treasuryService.postPayment(payment.id)).rejects.toBeInstanceOf(
      InsufficientBalanceException,
    );

    const expense = await treasuryService.createExpense({
      accountId: account.id,
      category: 'RENT',
      amount: '25',
      createdBy: actor.userId,
    });
    await expect(treasuryService.postExpense(expense.id)).rejects.toBeInstanceOf(
      InsufficientBalanceException,
    );

    expect(await readAccountBalance(account.id)).toBe('0.0000');
    const transactions = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM treasury_transactions WHERE account_id = $1',
      [account.id],
    );
    expect(requireRow(transactions.rows, 'transaction count').count).toBe(0);
    const statuses = await db.query<QueryResultRow>(
      `SELECT
         (SELECT status FROM payments WHERE id = $1) AS payment_status,
         (SELECT status FROM expenses WHERE id = $2) AS expense_status`,
      [payment.id, expense.id],
    );
    expect(requireRow(statuses.rows, 'statuses')).toMatchObject({
      payment_status: 'DRAFT',
      expense_status: 'DRAFT',
    });

    const funding = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '50',
      createdBy: actor.userId,
    });
    await treasuryService.postPayment(funding.id);

    const postedExpense = await treasuryService.postExpense(expense.id);
    expect(postedExpense.expense).toMatchObject({ id: expense.id, status: 'POSTED' });
    expect(postedExpense.treasuryTransaction).toMatchObject({
      accountId: account.id,
      txnType: 'CASH_OUT',
      amountSigned: '-25.0000',
      balanceAfter: '25.0000',
      refType: 'EXPENSE',
      refId: expense.id,
    });
    expect(await readAccountBalance(account.id)).toBe('25.0000');
  });

  it('rejects posting the same payment twice without appending duplicate entries', async () => {
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '20',
      createdBy: actor.userId,
    });

    await treasuryService.postPayment(payment.id);
    await expect(treasuryService.postPayment(payment.id)).rejects.toBeInstanceOf(
      DomainValidationException,
    );

    expect(await readAccountBalance(account.id)).toBe('20.0000');
    const transactions = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM treasury_transactions WHERE ref_id = $1',
      [payment.id],
    );
    expect(requireRow(transactions.rows, 'transaction count').count).toBe(1);
  });

  it('allocates payments to posted invoices and rolls back failed allocations', async () => {
    const customerId = await seedParty(db, { code: 'CUS1', type: 'CUSTOMER' });
    const warehouseId = await seedWarehouse(db, { code: 'WH1' });
    const invoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
      customerId,
      totalAmount: '100.0000',
    });
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '120',
      createdBy: actor.userId,
    });

    const first = await treasuryService.allocatePayment(payment.id, {
      invoiceType: 'SALES',
      invoiceId,
      allocatedAmount: '60',
    });
    expect(first).toMatchObject({
      paymentId: payment.id,
      invoiceType: 'SALES',
      invoiceId,
      allocatedAmount: '60.0000',
    });

    const invoiceAfterFirst = await db.query<InvoiceRow>(
      'SELECT paid_amount FROM sales_invoices WHERE id = $1',
      [invoiceId],
    );
    expect(requireRow(invoiceAfterFirst.rows, 'invoice').paid_amount).toBe('60.0000');

    await expect(
      treasuryService.allocatePayment(payment.id, {
        invoiceType: 'SALES',
        invoiceId,
        allocatedAmount: '50',
      }),
    ).rejects.toBeInstanceOf(DuplicateResourceException);

    const invoiceAfterFailure = await db.query<InvoiceRow>(
      'SELECT paid_amount FROM sales_invoices WHERE id = $1',
      [invoiceId],
    );
    expect(requireRow(invoiceAfterFailure.rows, 'invoice after failure').paid_amount).toBe(
      '60.0000',
    );

    const allocations = await db.query<AllocationRow>(
      `SELECT allocated_amount, invoice_type, invoice_id
         FROM payment_allocations
        WHERE payment_id = $1`,
      [payment.id],
    );
    expect(allocations.rows).toEqual([
      {
        allocated_amount: '60.0000',
        invoice_type: 'SALES',
        invoice_id: invoiceId,
      },
    ]);

    const smallPayment = await treasuryService.createPayment({
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '10',
      createdBy: actor.userId,
    });
    await expect(
      treasuryService.allocatePayment(smallPayment.id, {
        invoiceType: 'SALES',
        invoiceId,
        allocatedAmount: '15',
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const smallAllocations = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM payment_allocations WHERE payment_id = $1',
      [smallPayment.id],
    );
    expect(requireRow(smallAllocations.rows, 'small payment allocations').count).toBe(0);
  });

  it('reverses a posted payment with mirrored allocations, ledger, balances, and audit', async () => {
    const customerId = await seedParty(db, { code: 'CUS1', type: 'CUSTOMER' });
    const warehouseId = await seedWarehouse(db, { code: 'WH1' });
    const invoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
      customerId,
      totalAmount: '100.0000',
    });
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '120',
      createdBy: actor.userId,
    });
    await treasuryService.allocatePayment(payment.id, {
      invoiceType: 'SALES',
      invoiceId,
      allocatedAmount: '60',
    });
    const posted = await treasuryService.postPayment(payment.id);

    const result = await treasuryService.reversePayment(payment.id, {
      notes: 'Returned receipt',
      createdBy: actor.userId,
    });

    expect(result.payment).toMatchObject({
      direction: 'OUT',
      status: 'POSTED',
      accountId: account.id,
      partyId: customerId,
      amount: '120.0000',
      reversesPaymentId: payment.id,
      notes: 'Returned receipt',
    });
    expect(result.treasuryTransaction).toMatchObject({
      accountId: account.id,
      txnType: 'CASH_OUT',
      amountSigned: '-120.0000',
      balanceAfter: '0.0000',
      refType: 'PAYMENT',
      refId: result.payment.id,
      reversesTransactionId: posted.treasuryTransaction.id,
      createdBy: actor.userId,
    });
    expect(await readAccountBalance(account.id)).toBe('0.0000');
    expect(await readPartyBalance(customerId)).toBe('0.0000');

    const invoice = await db.query<InvoiceRow>(
      'SELECT paid_amount FROM sales_invoices WHERE id = $1',
      [invoiceId],
    );
    expect(requireRow(invoice.rows, 'reversed invoice').paid_amount).toBe('0.0000');

    const mirrored = await db.query<AllocationRow>(
      `SELECT allocated_amount, invoice_type, invoice_id
         FROM payment_allocations
        WHERE payment_id = $1`,
      [result.payment.id],
    );
    expect(mirrored.rows).toEqual([
      {
        allocated_amount: '60.0000',
        invoice_type: 'SALES',
        invoice_id: invoiceId,
      },
    ]);

    const audit = await db.query<QueryResultRow>(
      `SELECT action, user_id, entity_id::text AS entity_id, new_values
         FROM audit_logs
        WHERE entity_type = 'payment' AND action = 'PAYMENT_REVERSAL'`,
    );
    expect(requireRow(audit.rows, 'payment reversal audit')).toMatchObject({
      action: 'PAYMENT_REVERSAL',
      user_id: actor.userId,
      entity_id: result.payment.id,
    });

    await expect(
      treasuryService.reversePayment(payment.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);
    await expect(
      treasuryService.reversePayment(result.payment.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);
  });

  it('reverses a posted expense with an opposite ledger entry and audit', async () => {
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const funding = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '100',
      createdBy: actor.userId,
    });
    await treasuryService.postPayment(funding.id);
    const expense = await treasuryService.createExpense({
      accountId: account.id,
      category: 'RENT',
      amount: '30',
      createdBy: actor.userId,
    });
    const posted = await treasuryService.postExpense(expense.id);

    const result = await treasuryService.reverseExpense(expense.id, {
      createdBy: actor.userId,
    });

    expect(result.expense).toMatchObject({
      accountId: account.id,
      category: 'RENT',
      amount: '30.0000',
      status: 'POSTED',
      reversesExpenseId: expense.id,
    });
    expect(result.treasuryTransaction).toMatchObject({
      accountId: account.id,
      txnType: 'CASH_IN',
      amountSigned: '30.0000',
      balanceAfter: '100.0000',
      refType: 'EXPENSE',
      refId: result.expense.id,
      reversesTransactionId: posted.treasuryTransaction.id,
      createdBy: actor.userId,
    });
    expect(await readAccountBalance(account.id)).toBe('100.0000');

    const audit = await db.query<CountRow>(
      `SELECT count(*)::int AS count FROM audit_logs
        WHERE entity_type = 'expense' AND action = 'EXPENSE_REVERSAL'`,
    );
    expect(requireRow(audit.rows, 'expense reversal audit').count).toBe(1);

    await expect(
      treasuryService.reverseExpense(expense.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);
    await expect(
      treasuryService.reverseExpense(result.expense.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);
  });

  it('rejects reversing an inbound payment when the account cannot fund the refund', async () => {
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const receipt = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '100',
      createdBy: actor.userId,
    });
    await treasuryService.postPayment(receipt.id);
    const expense = await treasuryService.createExpense({
      accountId: account.id,
      category: 'RENT',
      amount: '80',
      createdBy: actor.userId,
    });
    await treasuryService.postExpense(expense.id);

    await expect(
      treasuryService.reversePayment(receipt.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(InsufficientBalanceException);
    expect(await readAccountBalance(account.id)).toBe('20.0000');
    const reversals = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM payments WHERE reverses_payment_id = $1',
      [receipt.id],
    );
    expect(requireRow(reversals.rows, 'reversals').count).toBe(0);
  });
});
