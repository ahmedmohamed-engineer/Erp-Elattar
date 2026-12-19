import { Inject, Injectable } from '@nestjs/common';
import { DecimalMath } from '../../../common/decimal.math';
import {
  DomainValidationException,
  EntityNotFoundException,
  InsufficientBalanceException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { PartiesService } from '../../parties/services/parties.service';
import { ProcurementService } from '../../procurement/services/procurement.service';
import { SalesService } from '../../sales/services/sales.service';
import type { AllocatePaymentDto } from '../dto/allocate-payment.dto';
import type { CreateExpenseDto } from '../dto/create-expense.dto';
import type { CreateFinancialAccountDto } from '../dto/create-financial-account.dto';
import type { CreatePaymentDto } from '../dto/create-payment.dto';
import type {
  ExpenseRecord,
  FinancialAccountRecord,
  PaymentAllocationRecord,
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
      await this.getAccountOrThrow(dto.accountId, tx);
      if (dto.partyId !== undefined) {
        await this.partiesService.findById(dto.partyId, tx.client);
      }

      return this.treasuryRepository.insertPayment(
        {
          direction: dto.direction,
          partyId: dto.partyId ?? null,
          accountId: dto.accountId,
          amount: normalizePositive(dto.amount, 'Payment amount'),
          paymentDate: dto.paymentDate ?? todayIsoDate(),
          createdBy: dto.createdBy,
          notes: dto.notes === undefined || dto.notes.trim() === '' ? null : dto.notes.trim(),
        },
        tx.client,
      );
    });
  }

  async allocatePayment(
    paymentId: string,
    dto: AllocatePaymentDto,
  ): Promise<PaymentAllocationRecord> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      const payment = await this.lockDraftPayment(paymentId, tx);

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
          createdBy: payment.createdBy,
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
      return { payment: posted, treasuryTransaction };
    });
  }

  async createExpense(dto: CreateExpenseDto): Promise<ExpenseRecord> {
    return this.runInTransaction(undefined, async (tx: TransactionContext) => {
      await this.getAccountOrThrow(dto.accountId, tx);
      const category = dto.category.trim();
      if (category === '') {
        throw new DomainValidationException('Expense category must not be empty', {
          accountId: dto.accountId,
        });
      }

      return this.treasuryRepository.insertExpense(
        {
          accountId: dto.accountId,
          category,
          amount: normalizePositive(dto.amount, 'Expense amount'),
          expenseDate: dto.expenseDate ?? todayIsoDate(),
          createdBy: dto.createdBy,
          notes: dto.notes === undefined || dto.notes.trim() === '' ? null : dto.notes.trim(),
        },
        tx.client,
      );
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
          createdBy: expense.createdBy,
          sourceLineId: null,
          reversesTransactionId: null,
        },
        tx.client,
      );

      const posted = await this.treasuryRepository.markExpensePosted(expense.id, tx.client);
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
}
