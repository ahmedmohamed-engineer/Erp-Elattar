import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DecimalMath } from '../../../common/decimal.math';
import type {
  InvoiceAllocationTotal,
  PartyBalanceImpact,
  ReconciliationDiscrepancy,
} from '../../../common/reconciliation/reconciliation.types';
import {
  DomainValidationException,
  EntityNotFoundException,
  InsufficientBalanceException,
} from '../../../common/exceptions/domain-exceptions';
import { resolveActorId } from '../../../common/transactions/actor';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { AuditService } from '../../audit/services/audit.service';
import { PartiesService } from '../../parties/services/parties.service';
import { ProcurementService } from '../../procurement/services/procurement.service';
import { SalesService } from '../../sales/services/sales.service';
import type { AllocatePaymentDto } from '../dto/allocate-payment.dto';
import type { CreateExpenseDto } from '../dto/create-expense.dto';
import type { CreateFinancialAccountDto } from '../dto/create-financial-account.dto';
import type { CreatePaymentDto } from '../dto/create-payment.dto';
import type { ReversePaymentDto } from '../dto/reverse-payment.dto';
import type { ReverseExpenseDto } from '../dto/reverse-expense.dto';
import type {
  ExpenseRecord,
  FinancialAccountRecord,
  PaymentAllocationRecord,
  OpeningBalanceTreasuryPostingInput,
  PaymentRecord,
  PostExpenseResult,
  PostPaymentResult,
  TreasuryTransactionRecord,
} from '../treasury.types';
import { TreasuryRepository } from '../repositories/treasury.repository';

const MONEY_SCALE = 4;

function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizePositive(value: string, field: string): string {
  const amount = DecimalMath.of(value);
  if (!amount.gt(0)) {
    throw new DomainValidationException(`${field} must be greater than zero`, { field, value });
  }
  return DecimalMath.toScaledString(amount, MONEY_SCALE);
}

@Injectable()
export class TreasuryService {
  constructor(
    private readonly treasuryRepository: TreasuryRepository,
    private readonly partiesService: PartiesService,
    private readonly procurementService: ProcurementService,
    private readonly salesService: SalesService,
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
    private readonly auditService: AuditService,
  ) {}

  async createFinancialAccount(dto: CreateFinancialAccountDto): Promise<FinancialAccountRecord> {
    return this.transactionRunner.run(async (tx: TransactionContext) => {
      return this.treasuryRepository.insertAccount(
        {
          code: normalizeCode(dto.code),
          nameAr: dto.nameAr.trim(),
          type: dto.type,
        },
        tx.client,
      );
    });
  }

  async listFinancialAccounts(): Promise<FinancialAccountRecord[]> {
    return this.treasuryRepository.listAccounts();
  }

  async getFinancialAccount(id: string): Promise<FinancialAccountRecord> {
    const account = await this.treasuryRepository.findAccountById(id);
    if (account === null) {
      throw new EntityNotFoundException('Financial account', id);
    }
    return account;
  }

  async listTreasuryTransactions(accountId?: string): Promise<TreasuryTransactionRecord[]> {
    return this.treasuryRepository.listTreasuryTransactions(accountId);
  }

  async createPayment(dto: CreatePaymentDto): Promise<PaymentRecord> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      await this.getAccountOrThrow(dto.accountId, tx);
      if (dto.partyId !== undefined) {
        await this.partiesService.findById(dto.partyId, tx.client);
      }

      const payment = await this.treasuryRepository.insertPayment(
        {
          direction: dto.direction,
          partyId: dto.partyId ?? null,
          accountId: dto.accountId,
          amount: normalizePositive(dto.amount, 'Payment amount'),
          paymentDate: dto.paymentDate ?? todayIsoDate(),
          createdBy: actorId,
          notes: dto.notes === undefined || dto.notes.trim() === '' ? null : dto.notes.trim(),
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'payment',
          entityId: payment.id,
          action: 'PAYMENT_CREATED',
          userId: actorId,
          newValues: {
            docNo: payment.docNo,
            direction: payment.direction,
            accountId: payment.accountId,
            partyId: payment.partyId,
            amount: payment.amount,
          },
        },
        tx.client,
      );
      return payment;
    });
  }

  async allocatePayment(
    paymentId: string,
    dto: AllocatePaymentDto,
  ): Promise<PaymentAllocationRecord> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const payment = await this.lockDraftPayment(paymentId, tx);
      const actorId = resolveActorId(tx, payment.createdBy);

      const allocatedAmount = normalizePositive(dto.allocatedAmount, 'Allocated amount');
      const existing = await this.treasuryRepository.listAllocationsByPaymentId(
        payment.id,
        tx.client,
      );
      const allocatedTotal = existing.reduce(
        (sum, allocation) => DecimalMath.add(sum, allocation.allocatedAmount),
        DecimalMath.of('0'),
      );

      if (DecimalMath.add(allocatedTotal, allocatedAmount).gt(payment.amount)) {
        throw new DomainValidationException('Allocated amount exceeds payment amount', {
          paymentId,
          allocatedTotal: allocatedTotal.toString(),
          amount: payment.amount,
          requested: allocatedAmount,
        });
      }

      const allocation = await this.treasuryRepository.insertPaymentAllocation(
        {
          paymentId: payment.id,
          invoiceType: dto.invoiceType,
          invoiceId: dto.invoiceId,
          allocatedAmount,
        },
        tx.client,
      );

      if (dto.invoiceType === 'PURCHASE') {
        await this.procurementService.applyPaymentAllocation(
          dto.invoiceId,
          allocation.allocatedAmount,
          tx,
        );
      } else {
        await this.salesService.applyPaymentAllocation(
          dto.invoiceId,
          allocation.allocatedAmount,
          tx,
        );
      }
      await this.auditService.record(
        {
          entityType: 'payment_allocation',
          entityId: allocation.id,
          action: 'PAYMENT_ALLOCATED',
          userId: actorId,
          newValues: {
            paymentId: allocation.paymentId,
            invoiceType: allocation.invoiceType,
            invoiceId: allocation.invoiceId,
            allocatedAmount: allocation.allocatedAmount,
          },
        },
        tx.client,
      );

      return allocation;
    });
  }

  /**
   * Posts a draft payment: locks the header, then the party, then the
   * financial account (deterministic lock order), appends the treasury ledger
   * row, adjusts the party balance, and marks the payment POSTED atomically.
   */
  async postPayment(paymentId: string, context?: TransactionContext): Promise<PostPaymentResult> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const payment = await this.treasuryRepository.lockPaymentForUpdate(paymentId, tx.client);
      if (payment === null) {
        throw new EntityNotFoundException('Payment', paymentId);
      }
      if (payment.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT payments can be posted', {
          paymentId,
          status: payment.status,
        });
      }
      const actorId = resolveActorId(tx, payment.createdBy);

      const allocations = await this.treasuryRepository.listAllocationsByPaymentId(
        payment.id,
        tx.client,
      );
      const allocatedTotal = allocations.reduce(
        (sum, allocation) => DecimalMath.add(sum, allocation.allocatedAmount),
        DecimalMath.of('0'),
      );
      if (allocatedTotal.gt(payment.amount)) {
        throw new DomainValidationException('Allocated amount exceeds payment amount', {
          paymentId,
          allocatedTotal: allocatedTotal.toString(),
          amount: payment.amount,
        });
      }

      if (payment.partyId !== null) {
        await this.partiesService.lockForUpdate(payment.partyId, tx.client);
      }

      const account = await this.treasuryRepository.lockAccountForUpdate(
        payment.accountId,
        tx.client,
      );
      if (account === null) {
        throw new EntityNotFoundException('Financial account', payment.accountId);
      }

      const amount = DecimalMath.of(payment.amount);
      const isInbound = payment.direction === 'IN';
      const balance = DecimalMath.of(account.currentBalance);

      if (!isInbound && balance.lt(amount)) {
        throw new InsufficientBalanceException(`Insufficient balance in account ${account.code}`, {
          accountId: account.id,
          balance: account.currentBalance,
          requested: payment.amount,
        });
      }

      const signedAmount = isInbound ? amount : amount.neg();
      const treasuryTransaction = await this.treasuryRepository.insertTreasuryTransaction(
        {
          accountId: account.id,
          txnType: isInbound ? 'CASH_IN' : 'CASH_OUT',
          amountSigned: DecimalMath.toScaledString(signedAmount, MONEY_SCALE),
          balanceAfter: DecimalMath.toScaledString(
            DecimalMath.add(balance, signedAmount),
            MONEY_SCALE,
          ),
          refType: 'PAYMENT',
          refId: payment.id,
          createdBy: actorId,
          sourceLineId: null,
          reversesTransactionId: null,
        },
        tx.client,
      );

      if (payment.partyId !== null) {
        const partyDelta = isInbound ? amount.neg() : amount;
        await this.partiesService.adjustBalance(payment.partyId, partyDelta.toString(), tx.client);
      }

      const posted = await this.treasuryRepository.markPaymentPosted(payment.id, tx.client);
      await this.auditService.record(
        {
          entityType: 'payment',
          entityId: posted.id,
          action: 'PAYMENT_POSTED',
          userId: actorId,
          newValues: {
            docNo: posted.docNo,
            direction: posted.direction,
            accountId: posted.accountId,
            partyId: posted.partyId,
            amount: posted.amount,
            treasuryTransactionId: treasuryTransaction.id,
          },
        },
        tx.client,
      );
      return { payment: posted, treasuryTransaction };
    });
  }

  async postOpeningBalanceLine(
    input: OpeningBalanceTreasuryPostingInput,
    context?: TransactionContext,
  ): Promise<TreasuryTransactionRecord> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, input.createdBy);
      if (input.refId.trim() === '' || input.sourceLineId.trim() === '') {
        throw new DomainValidationException(
          'Opening balance treasury lines require document and line references',
          { refId: input.refId, sourceLineId: input.sourceLineId },
        );
      }
      const account = await this.treasuryRepository.lockAccountForUpdate(
        input.accountId,
        tx.client,
      );
      if (account === null) {
        throw new EntityNotFoundException('Financial account', input.accountId);
      }

      const amount = normalizePositive(input.amount, 'Opening balance amount');
      const isInbound = input.direction === 'IN';
      const signedAmount = isInbound ? DecimalMath.of(amount) : DecimalMath.of(amount).neg();
      const balance = DecimalMath.of(account.currentBalance);

      return this.treasuryRepository.insertTreasuryTransaction(
        {
          accountId: account.id,
          txnType: isInbound ? 'CASH_IN' : 'CASH_OUT',
          amountSigned: DecimalMath.toScaledString(signedAmount, MONEY_SCALE),
          balanceAfter: DecimalMath.toScaledString(
            DecimalMath.add(balance, signedAmount),
            MONEY_SCALE,
          ),
          refType: 'OPENING_BALANCE',
          refId: input.refId,
          createdBy: actorId,
          sourceLineId: input.sourceLineId,
          reversesTransactionId: input.reversesTransactionId ?? null,
        },
        tx.client,
      );
    });
  }

  async createExpense(dto: CreateExpenseDto): Promise<ExpenseRecord> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      await this.getAccountOrThrow(dto.accountId, tx);
      const category = dto.category.trim();
      if (category === '') {
        throw new DomainValidationException('Expense category must not be empty', {
          accountId: dto.accountId,
        });
      }

      const expense = await this.treasuryRepository.insertExpense(
        {
          accountId: dto.accountId,
          category,
          amount: normalizePositive(dto.amount, 'Expense amount'),
          expenseDate: dto.expenseDate ?? todayIsoDate(),
          createdBy: actorId,
          notes: dto.notes === undefined || dto.notes.trim() === '' ? null : dto.notes.trim(),
        },
        tx.client,
      );
      await this.auditService.record(
        {
          entityType: 'expense',
          entityId: expense.id,
          action: 'EXPENSE_CREATED',
          userId: actorId,
          newValues: {
            docNo: expense.docNo,
            accountId: expense.accountId,
            category: expense.category,
            amount: expense.amount,
          },
        },
        tx.client,
      );
      return expense;
    });
  }

  /**
   * Posts a draft expense: locks the header then the account, checks the
   * available balance, appends the treasury ledger row, and marks the expense
   * POSTED atomically.
   */
  async postExpense(expenseId: string, context?: TransactionContext): Promise<PostExpenseResult> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const expense = await this.treasuryRepository.lockExpenseForUpdate(expenseId, tx.client);
      if (expense === null) {
        throw new EntityNotFoundException('Expense', expenseId);
      }
      if (expense.status !== 'DRAFT') {
        throw new DomainValidationException('Only DRAFT expenses can be posted', {
          expenseId,
          status: expense.status,
        });
      }
      const actorId = resolveActorId(tx, expense.createdBy);

      const account = await this.treasuryRepository.lockAccountForUpdate(
        expense.accountId,
        tx.client,
      );
      if (account === null) {
        throw new EntityNotFoundException('Financial account', expense.accountId);
      }

      const amount = DecimalMath.of(expense.amount);
      const balance = DecimalMath.of(account.currentBalance);
      if (balance.lt(amount)) {
        throw new InsufficientBalanceException(`Insufficient balance in account ${account.code}`, {
          accountId: account.id,
          balance: account.currentBalance,
          requested: expense.amount,
        });
      }

      const treasuryTransaction = await this.treasuryRepository.insertTreasuryTransaction(
        {
          accountId: account.id,
          txnType: 'CASH_OUT',
          amountSigned: DecimalMath.toScaledString(amount.neg(), MONEY_SCALE),
          balanceAfter: DecimalMath.toScaledString(DecimalMath.sub(balance, amount), MONEY_SCALE),
          refType: 'EXPENSE',
          refId: expense.id,
          createdBy: actorId,
          sourceLineId: null,
          reversesTransactionId: null,
        },
        tx.client,
      );

      const posted = await this.treasuryRepository.markExpensePosted(expense.id, tx.client);
      await this.auditService.record(
        {
          entityType: 'expense',
          entityId: posted.id,
          action: 'EXPENSE_POSTED',
          userId: actorId,
          newValues: {
            docNo: posted.docNo,
            accountId: posted.accountId,
            category: posted.category,
            amount: posted.amount,
            treasuryTransactionId: treasuryTransaction.id,
          },
        },
        tx.client,
      );
      return { expense: posted, treasuryTransaction };
    });
  }

  async reversePayment(
    paymentId: string,
    dto: ReversePaymentDto = {},
    context?: TransactionContext,
  ): Promise<PostPaymentResult> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const original = await this.treasuryRepository.lockPaymentForUpdate(paymentId, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Payment', paymentId);
      }
      if (original.status !== 'POSTED') {
        throw new DomainValidationException('Only POSTED payments can be reversed', {
          paymentId,
          status: original.status,
        });
      }
      if (original.reversesPaymentId !== null) {
        throw new DomainValidationException('A payment reversal cannot be reversed', {
          paymentId,
        });
      }
      const existingReversalId = await this.treasuryRepository.findPaymentReversalId(
        original.id,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DomainValidationException('Payment has already been reversed', {
          paymentId,
          existingReversalId,
        });
      }

      const allocations = await this.treasuryRepository.listAllocationsByPaymentId(
        original.id,
        tx.client,
      );
      if (original.partyId !== null) {
        await this.partiesService.lockForUpdate(original.partyId, tx.client);
      }
      const account = await this.treasuryRepository.lockAccountForUpdate(
        original.accountId,
        tx.client,
      );
      if (account === null) {
        throw new EntityNotFoundException('Financial account', original.accountId);
      }
      const originalTransaction = await this.treasuryRepository.findTreasuryTransactionByRef(
        'PAYMENT',
        original.id,
        tx.client,
      );
      if (originalTransaction === null) {
        throw new DomainValidationException('Posted payment has no treasury transaction', {
          paymentId: original.id,
        });
      }

      if (
        original.direction === 'IN' &&
        DecimalMath.of(account.currentBalance).lt(DecimalMath.of(original.amount))
      ) {
        throw new InsufficientBalanceException(`Insufficient balance in account ${account.code}`, {
          accountId: account.id,
          balance: account.currentBalance,
          requested: original.amount,
          paymentId: original.id,
        });
      }

      const notes =
        dto.notes === undefined || dto.notes.trim() === ''
          ? `Reversal of ${original.docNo}`
          : dto.notes.trim();
      const reversal = await this.treasuryRepository.insertPayment(
        {
          direction: original.direction === 'IN' ? 'OUT' : 'IN',
          partyId: original.partyId,
          accountId: original.accountId,
          amount: original.amount,
          paymentDate: todayIsoDate(),
          createdBy: actorId,
          notes,
          reversesPaymentId: original.id,
        },
        tx.client,
      );

      const orderedAllocations = [...allocations].sort((left, right) =>
        `${left.invoiceType}:${left.invoiceId}:${left.id}`.localeCompare(
          `${right.invoiceType}:${right.invoiceId}:${right.id}`,
        ),
      );
      for (const allocation of orderedAllocations) {
        const mirrored = await this.treasuryRepository.insertPaymentAllocation(
          {
            paymentId: reversal.id,
            invoiceType: allocation.invoiceType,
            invoiceId: allocation.invoiceId,
            allocatedAmount: allocation.allocatedAmount,
            reversesAllocationId: allocation.id,
          },
          tx.client,
        );
        if (mirrored.invoiceType === 'PURCHASE') {
          await this.procurementService.reversePaymentAllocation(
            mirrored.invoiceId,
            mirrored.allocatedAmount,
            tx,
          );
        } else {
          await this.salesService.reversePaymentAllocation(
            mirrored.invoiceId,
            mirrored.allocatedAmount,
            tx,
          );
        }
      }

      const reversalAmount = DecimalMath.of(originalTransaction.amountSigned).neg();
      const reversalBalance = DecimalMath.add(
        DecimalMath.of(account.currentBalance),
        reversalAmount,
      );
      const treasuryTransaction = await this.treasuryRepository.insertTreasuryTransaction(
        {
          accountId: account.id,
          txnType: original.direction === 'IN' ? 'CASH_OUT' : 'CASH_IN',
          amountSigned: DecimalMath.toScaledString(reversalAmount, MONEY_SCALE),
          balanceAfter: DecimalMath.toScaledString(reversalBalance, MONEY_SCALE),
          refType: 'PAYMENT',
          refId: reversal.id,
          createdBy: actorId,
          sourceLineId: null,
          reversesTransactionId: originalTransaction.id,
        },
        tx.client,
      );

      if (reversal.partyId !== null) {
        const partyDelta =
          reversal.direction === 'IN'
            ? DecimalMath.of(reversal.amount).neg()
            : DecimalMath.of(reversal.amount);
        await this.partiesService.adjustBalance(reversal.partyId, partyDelta.toString(), tx.client);
      }

      const posted = await this.treasuryRepository.markPaymentPosted(reversal.id, tx.client);
      await this.auditService.record(
        {
          entityType: 'payment',
          entityId: posted.id,
          action: 'PAYMENT_REVERSAL',
          userId: actorId,
          newValues: {
            originalPaymentId: original.id,
            reversalPaymentId: posted.id,
            reversesTransactionId: originalTransaction.id,
            notes,
          },
        },
        tx.client,
      );
      return { payment: posted, treasuryTransaction };
    });
  }

  async reverseExpense(
    expenseId: string,
    dto: ReverseExpenseDto = {},
    context?: TransactionContext,
  ): Promise<PostExpenseResult> {
    return this.runInTransaction(context, async (tx: TransactionContext) => {
      const actorId = resolveActorId(tx, dto.createdBy);
      const original = await this.treasuryRepository.lockExpenseForUpdate(expenseId, tx.client);
      if (original === null) {
        throw new EntityNotFoundException('Expense', expenseId);
      }
      if (original.status !== 'POSTED') {
        throw new DomainValidationException('Only POSTED expenses can be reversed', {
          expenseId,
          status: original.status,
        });
      }
      if (original.reversesExpenseId !== null) {
        throw new DomainValidationException('An expense reversal cannot be reversed', {
          expenseId,
        });
      }
      const existingReversalId = await this.treasuryRepository.findExpenseReversalId(
        original.id,
        tx.client,
      );
      if (existingReversalId !== null) {
        throw new DomainValidationException('Expense has already been reversed', {
          expenseId,
          existingReversalId,
        });
      }

      const account = await this.treasuryRepository.lockAccountForUpdate(
        original.accountId,
        tx.client,
      );
      if (account === null) {
        throw new EntityNotFoundException('Financial account', original.accountId);
      }
      const originalTransaction = await this.treasuryRepository.findTreasuryTransactionByRef(
        'EXPENSE',
        original.id,
        tx.client,
      );
      if (originalTransaction === null) {
        throw new DomainValidationException('Posted expense has no treasury transaction', {
          expenseId: original.id,
        });
      }

      const notes =
        dto.notes === undefined || dto.notes.trim() === ''
          ? `Reversal of ${original.docNo}`
          : dto.notes.trim();
      const reversal = await this.treasuryRepository.insertExpense(
        {
          accountId: original.accountId,
          category: original.category,
          amount: original.amount,
          expenseDate: todayIsoDate(),
          createdBy: actorId,
          notes,
          reversesExpenseId: original.id,
        },
        tx.client,
      );

      const reversalAmount = DecimalMath.of(originalTransaction.amountSigned).neg();
      const treasuryTransaction = await this.treasuryRepository.insertTreasuryTransaction(
        {
          accountId: account.id,
          txnType: 'CASH_IN',
          amountSigned: DecimalMath.toScaledString(reversalAmount, MONEY_SCALE),
          balanceAfter: DecimalMath.toScaledString(
            DecimalMath.add(DecimalMath.of(account.currentBalance), reversalAmount),
            MONEY_SCALE,
          ),
          refType: 'EXPENSE',
          refId: reversal.id,
          createdBy: actorId,
          sourceLineId: null,
          reversesTransactionId: originalTransaction.id,
        },
        tx.client,
      );

      const posted = await this.treasuryRepository.markExpensePosted(reversal.id, tx.client);
      await this.auditService.record(
        {
          entityType: 'expense',
          entityId: posted.id,
          action: 'EXPENSE_REVERSAL',
          userId: actorId,
          newValues: {
            originalExpenseId: original.id,
            reversalExpenseId: posted.id,
            reversesTransactionId: originalTransaction.id,
            notes,
          },
        },
        tx.client,
      );
      return { expense: posted, treasuryTransaction };
    });
  }

  private runInTransaction<T>(
    context: TransactionContext | undefined,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    return context === undefined ? this.transactionRunner.run(work) : work(context);
  }

  private async lockDraftPayment(
    paymentId: string,
    tx: TransactionContext,
  ): Promise<PaymentRecord> {
    const payment = await this.treasuryRepository.lockPaymentForUpdate(paymentId, tx.client);
    if (payment === null) {
      throw new EntityNotFoundException('Payment', paymentId);
    }
    if (payment.status !== 'DRAFT') {
      throw new DomainValidationException('Only DRAFT payments can be modified', {
        paymentId,
        status: payment.status,
      });
    }
    return payment;
  }

  private async getAccountOrThrow(
    accountId: string,
    tx: TransactionContext,
  ): Promise<FinancialAccountRecord> {
    const account = await this.treasuryRepository.findAccountById(accountId, tx.client);
    if (account === null) {
      throw new EntityNotFoundException('Financial account', accountId);
    }
    return account;
  }
  async reconcileAccounts(client?: PoolClient): Promise<ReconciliationDiscrepancy[]> {
    const accounts = await this.treasuryRepository.listAccountReconciliation(client);
    const discrepancies: ReconciliationDiscrepancy[] = [];
    for (const account of accounts) {
      const actual = DecimalMath.toScaledString(account.currentBalance, MONEY_SCALE);
      const expectedLedger = DecimalMath.toScaledString(account.ledgerTotal, MONEY_SCALE);
      if (!DecimalMath.equals(account.currentBalance, account.ledgerTotal)) {
        discrepancies.push({
          check: 'financial_accounts',
          entityType: 'financial_account',
          entityId: account.id,
          expected: expectedLedger,
          actual,
          message: `Financial account ${account.code} current_balance does not match treasury ledger total`,
          details: { accountCode: account.code },
        });
      }
      if (account.latestBalanceAfter !== null) {
        const expectedLatest = DecimalMath.toScaledString(account.latestBalanceAfter, MONEY_SCALE);
        if (!DecimalMath.equals(account.currentBalance, account.latestBalanceAfter)) {
          discrepancies.push({
            check: 'financial_accounts',
            entityType: 'financial_account',
            entityId: account.id,
            expected: expectedLatest,
            actual,
            message: `Financial account ${account.code} current_balance does not match latest treasury balance_after`,
            details: { accountCode: account.code },
          });
        }
      }
    }
    return discrepancies;
  }

  async reconcileDocuments(client?: PoolClient): Promise<ReconciliationDiscrepancy[]> {
    const documents = await this.treasuryRepository.listDocumentReconciliation(client);
    const orphans = await this.treasuryRepository.listOrphanTreasuryTransactions(client);
    const discrepancies: ReconciliationDiscrepancy[] = [];
    for (const document of documents) {
      const label = document.documentType === 'PAYMENT' ? 'Payment' : 'Expense';
      const entityType = document.documentType === 'PAYMENT' ? 'payment' : 'expense';
      const expectedCount = document.status === 'POSTED' ? 1 : 0;
      if (document.transactionCount !== expectedCount) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType,
          entityId: document.id,
          expected: String(expectedCount),
          actual: String(document.transactionCount),
          message:
            expectedCount === 1
              ? `Posted ${label.toLowerCase()} ${document.docNo} must have exactly one matching treasury transaction`
              : `Draft ${label.toLowerCase()} ${document.docNo} must not have a treasury transaction`,
          details: { docNo: document.docNo, status: document.status },
        });
      }
      if (document.transactionCount !== 1 || document.transactionId === null) {
        continue;
      }
      if (document.transactionAccountId !== document.accountId) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType,
          entityId: document.id,
          expected: document.accountId,
          actual: document.transactionAccountId ?? 'NULL',
          message: `${label} ${document.docNo} treasury transaction account does not match document account`,
          details: {
            docNo: document.docNo,
            transactionId: document.transactionId,
          },
        });
      }
      const expectedSigned =
        document.documentType === 'PAYMENT'
          ? document.direction === 'IN'
            ? DecimalMath.of(document.amount)
            : DecimalMath.of(document.amount).neg()
          : DecimalMath.of(document.amount).neg();
      const actualSigned = document.transactionAmountSigned ?? '0';
      if (!DecimalMath.equals(actualSigned, expectedSigned)) {
        discrepancies.push({
          check: 'treasury_documents',
          entityType,
          entityId: document.id,
          expected: DecimalMath.toScaledString(expectedSigned, MONEY_SCALE),
          actual: DecimalMath.toScaledString(actualSigned, MONEY_SCALE),
          message: `${label} ${document.docNo} treasury transaction amount does not match document amount`,
          details: {
            docNo: document.docNo,
            transactionId: document.transactionId,
          },
        });
      }
    }
    for (const orphan of orphans) {
      discrepancies.push({
        check: 'treasury_documents',
        entityType: 'treasury_transaction',
        entityId: orphan.id,
        expected: 'NO_ORPHAN',
        actual: `${orphan.refType}:${orphan.refId ?? 'NULL'}`,
        message: 'Treasury transaction references a missing payment or expense',
        details: { refType: orphan.refType, refId: orphan.refId },
      });
    }
    return discrepancies;
  }

  async listEffectiveAllocationTotals(client?: PoolClient): Promise<InvoiceAllocationTotal[]> {
    return this.treasuryRepository.listEffectiveAllocationTotals(client);
  }

  async listPostedPartyPaymentImpacts(client?: PoolClient): Promise<PartyBalanceImpact[]> {
    return this.treasuryRepository.listPostedPartyPaymentImpacts(client);
  }
}
