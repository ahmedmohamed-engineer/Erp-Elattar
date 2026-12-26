import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  InsufficientBalanceException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { AuditService } from '../../audit/services/audit.service';
import { PartiesService } from '../../parties/services/parties.service';
import type { PartyRecord } from '../../parties/parties.types';
import { ProcurementService } from '../../procurement/services/procurement.service';
import { SalesService } from '../../sales/services/sales.service';
import { TreasuryRepository } from '../repositories/treasury.repository';
import type {
  ExpenseRecord,
  FinancialAccountRecord,
  PaymentAllocationRecord,
  PaymentRecord,
  TreasuryTransactionRecord,
} from '../treasury.types';
import { TreasuryService } from './treasury.service';

class FakeTransactionRunner implements TransactionRunner {
  readonly client = { query: jest.fn() } as unknown as PoolClient;
  readonly contexts: TransactionContext[] = [];

  async run<T>(
    work: (tx: TransactionContext) => Promise<T>,
    _options?: TransactionOptions,
  ): Promise<T> {
    const context: TransactionContext = {
      id: `tx-${this.contexts.length + 1}`,
      client: this.client,
    };
    this.contexts.push(context);
    const result = await work(context);
    return result;
  }
}

type Mocked<T> = { [K in keyof T]: jest.Mock };

const accountId = '0b9c1e5a-1111-4111-8111-111111111111';
const paymentId = '0b9c1e5a-2222-4222-8222-222222222222';
const expenseId = '0b9c1e5a-3333-4333-8333-333333333333';
const partyId = '0b9c1e5a-4444-4444-8444-444444444444';
const createdBy = '0b9c1e5a-5555-4555-8555-555555555555';
const invoiceId = '0b9c1e5a-6666-4666-8666-666666666666';

const timestamp = new Date('2026-01-01T00:00:00.000Z');

const account: FinancialAccountRecord = {
  id: accountId,
  code: 'CASH-1',
  nameAr: 'خزنة',
  type: 'CASH',
  currency: 'EGP',
  currentBalance: '1000.0000',
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const party: PartyRecord = {
  id: partyId,
  code: 'P-1',
  type: 'CUSTOMER',
  name: 'عميل',
  phone: null,
  creditLimit: null,
  currentBalance: '0.0000',
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

function payment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: paymentId,
    docNo: 'PAY-000001',
    direction: 'IN',
    partyId,
    accountId,
    amount: '100.0000',
    paymentDate: '2026-01-01',
    status: 'DRAFT',
    createdBy,
    postedAt: null,
    notes: null,
    reversesPaymentId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function expense(overrides: Partial<ExpenseRecord> = {}): ExpenseRecord {
  return {
    id: expenseId,
    docNo: 'EXP-000001',
    accountId,
    category: 'Rent',
    amount: '50.0000',
    expenseDate: '2026-01-01',
    status: 'DRAFT',
    createdBy,
    postedAt: null,
    notes: null,
    reversesExpenseId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function treasuryTransaction(
  overrides: Partial<TreasuryTransactionRecord> = {},
): TreasuryTransactionRecord {
  return {
    id: '1',
    accountId,
    txnType: 'CASH_IN',
    amountSigned: '100.0000',
    balanceAfter: '1100.0000',
    refType: 'PAYMENT',
    refId: paymentId,
    createdBy,
    sourceLineId: null,
    reversesTransactionId: null,
    createdAt: timestamp,
    ...overrides,
  };
}

function allocation(overrides: Partial<PaymentAllocationRecord> = {}): PaymentAllocationRecord {
  return {
    id: '0b9c1e5a-7777-4777-8777-777777777777',
    paymentId,
    invoiceType: 'SALES',
    invoiceId,
    allocatedAmount: '90.0000',
    reversesAllocationId: null,
    createdAt: timestamp,
    ...overrides,
  };
}

function createRepositoryMock(): Mocked<TreasuryRepository> {
  return {
    findAccountById: jest.fn(),
    listAccounts: jest.fn(),
    insertAccount: jest.fn(),
    lockAccountForUpdate: jest.fn(),
    findPaymentById: jest.fn(),
    findPaymentReversalId: jest.fn(),
    findExpenseReversalId: jest.fn(),
    findTreasuryTransactionByRef: jest.fn(),
    lockPaymentForUpdate: jest.fn(),
    insertPayment: jest.fn(),
    markPaymentPosted: jest.fn(),
    insertPaymentAllocation: jest.fn(),
    listAllocationsByPaymentId: jest.fn(),
    findExpenseById: jest.fn(),
    lockExpenseForUpdate: jest.fn(),
    insertExpense: jest.fn(),
    markExpensePosted: jest.fn(),
    insertTreasuryTransaction: jest.fn(),
    listTreasuryTransactions: jest.fn(),
    listAccountReconciliation: jest.fn(),
    listDocumentReconciliation: jest.fn(),
    listOrphanTreasuryTransactions: jest.fn(),
    listEffectiveAllocationTotals: jest.fn(),
    listPostedPartyPaymentImpacts: jest.fn(),
  };
}

function createPartiesMock(): Mocked<PartiesService> {
  return {
    listParties: jest.fn(),
    createParty: jest.fn(),
    getParty: jest.fn(),
    updateParty: jest.fn(),
    findById: jest.fn(),
    lockForUpdate: jest.fn(),
    adjustBalance: jest.fn(),
    listBalanceSnapshots: jest.fn(),
  };
}

function createProcurementMock(): Mocked<ProcurementService> {
  return {
    createPurchaseInvoice: jest.fn(),
    postPurchaseInvoice: jest.fn(),
    createPurchaseReturn: jest.fn(),
    postPurchaseReturn: jest.fn(),
    applyPaymentAllocation: jest.fn(),
    reversePaymentAllocation: jest.fn(),
    getPurchaseInvoice: jest.fn(),
    getPurchaseReturn: jest.fn(),
    reconcilePaidAmounts: jest.fn(),
    listPostedPartyBalanceImpacts: jest.fn(),
  };
}

function createSalesMock(): Mocked<SalesService> {
  return {
    createSalesInvoice: jest.fn(),
    postSalesInvoice: jest.fn(),
    createSalesReturn: jest.fn(),
    postSalesReturn: jest.fn(),
    applyPaymentAllocation: jest.fn(),
    reversePaymentAllocation: jest.fn(),
    getSalesInvoice: jest.fn(),
    getSalesReturn: jest.fn(),
    reconcilePaidAmounts: jest.fn(),
    reconcileCogs: jest.fn(),
    listPostedPartyBalanceImpacts: jest.fn(),
  };
}

describe('TreasuryService', () => {
  let service: TreasuryService;
  let repository: Mocked<TreasuryRepository>;
  let parties: Mocked<PartiesService>;
  let procurement: Mocked<ProcurementService>;
  let sales: Mocked<SalesService>;
  let audit: Mocked<AuditService>;
  let transactionRunner: FakeTransactionRunner;

  beforeEach(async () => {
    repository = createRepositoryMock();
    parties = createPartiesMock();
    procurement = createProcurementMock();
    sales = createSalesMock();
    audit = { record: jest.fn() };
    transactionRunner = new FakeTransactionRunner();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TreasuryService,
        { provide: TreasuryRepository, useValue: repository },
        { provide: PartiesService, useValue: parties },
        { provide: ProcurementService, useValue: procurement },
        { provide: SalesService, useValue: sales },
        { provide: AuditService, useValue: audit },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<TreasuryService>(TreasuryService);

    repository.findAccountById.mockResolvedValue(account);
    repository.lockAccountForUpdate.mockResolvedValue(account);
    parties.findById.mockResolvedValue(party);
    parties.lockForUpdate.mockResolvedValue(party);
    parties.adjustBalance.mockResolvedValue(party);
  });

  describe('accounts', () => {
    it('normalizes the code and inserts inside a transaction', async () => {
      repository.insertAccount.mockResolvedValue(account);

      const result = await service.createFinancialAccount({
        code: ' cash-1 ',
        nameAr: 'خزنة',
        type: 'CASH',
      });

      expect(repository.insertAccount).toHaveBeenCalledWith(
        { code: 'CASH-1', nameAr: 'خزنة', type: 'CASH' },
        transactionRunner.client,
      );
      expect(result).toBe(account);
    });

    it('throws EntityNotFoundException for an unknown account', async () => {
      repository.findAccountById.mockResolvedValue(null);

      await expect(service.getFinancialAccount(accountId)).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });

  describe('createPayment', () => {
    it('normalizes the amount to 4dp and stores a DRAFT payment', async () => {
      repository.insertPayment.mockResolvedValue(payment());

      await service.createPayment({
        direction: 'IN',
        partyId,
        accountId,
        amount: '10.005',
        paymentDate: '2026-01-01',
        createdBy,
      });

      expect(parties.findById).toHaveBeenCalledWith(partyId, transactionRunner.client);
      expect(repository.insertPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          direction: 'IN',
          partyId,
          accountId,
          amount: '10.0050',
          paymentDate: '2026-01-01',
          createdBy,
          notes: null,
        }),
        transactionRunner.client,
      );
    });

    it('rejects an unknown account', async () => {
      repository.findAccountById.mockResolvedValue(null);

      await expect(
        service.createPayment({ direction: 'IN', accountId, amount: '10', createdBy }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(repository.insertPayment).not.toHaveBeenCalled();
    });
  });

  describe('allocatePayment', () => {
    it('rejects allocations on a posted payment', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment({ status: 'POSTED' }));

      await expect(
        service.allocatePayment(paymentId, {
          invoiceType: 'SALES',
          invoiceId,
          allocatedAmount: '10',
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertPaymentAllocation).not.toHaveBeenCalled();
    });

    it('rejects allocations that exceed the payment amount', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment());
      repository.listAllocationsByPaymentId.mockResolvedValue([allocation()]);

      await expect(
        service.allocatePayment(paymentId, {
          invoiceType: 'SALES',
          invoiceId,
          allocatedAmount: '20',
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertPaymentAllocation).not.toHaveBeenCalled();
    });

    it('inserts a normalized allocation', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment());
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.insertPaymentAllocation.mockResolvedValue(
        allocation({ allocatedAmount: '10.5000' }),
      );

      await service.allocatePayment(paymentId, {
        invoiceType: 'SALES',
        invoiceId,
        allocatedAmount: '10.5',
      });

      expect(repository.insertPaymentAllocation).toHaveBeenCalledWith(
        {
          paymentId,
          invoiceType: 'SALES',
          invoiceId,
          allocatedAmount: '10.5000',
        },
        transactionRunner.client,
      );
    });

    it('applies SALES allocations to the sales invoice paid_amount in the same transaction', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment());
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.insertPaymentAllocation.mockResolvedValue(
        allocation({ allocatedAmount: '10.5000' }),
      );

      await service.allocatePayment(paymentId, {
        invoiceType: 'SALES',
        invoiceId,
        allocatedAmount: '10.5',
      });

      const tx = transactionRunner.contexts[0];
      expect(sales.applyPaymentAllocation).toHaveBeenCalledWith(invoiceId, '10.5000', tx);
      expect(procurement.applyPaymentAllocation).not.toHaveBeenCalled();
    });

    it('applies PURCHASE allocations to the purchase invoice paid_amount in the same transaction', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment({ direction: 'OUT' }));
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.insertPaymentAllocation.mockResolvedValue(
        allocation({ invoiceType: 'PURCHASE', allocatedAmount: '10.5000' }),
      );

      await service.allocatePayment(paymentId, {
        invoiceType: 'PURCHASE',
        invoiceId,
        allocatedAmount: '10.5',
      });

      const tx = transactionRunner.contexts[0];
      expect(procurement.applyPaymentAllocation).toHaveBeenCalledWith(invoiceId, '10.5000', tx);
      expect(sales.applyPaymentAllocation).not.toHaveBeenCalled();
    });

    it('propagates duplicate allocation errors', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment());
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.insertPaymentAllocation.mockRejectedValue(
        new DuplicateResourceException(
          'Payment allocation',
          'uq_payment_allocations_payment_invoice',
          'dup',
        ),
      );

      await expect(
        service.allocatePayment(paymentId, {
          invoiceType: 'SALES',
          invoiceId,
          allocatedAmount: '10',
        }),
      ).rejects.toBeInstanceOf(DuplicateResourceException);
    });
  });

  describe('postPayment', () => {
    it('appends a CASH_IN ledger row and reduces the customer receivable', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment());
      repository.listAllocationsByPaymentId.mockResolvedValue([allocation()]);
      repository.insertTreasuryTransaction.mockResolvedValue(treasuryTransaction());
      repository.markPaymentPosted.mockResolvedValue(
        payment({ status: 'POSTED', postedAt: timestamp }),
      );

      const result = await service.postPayment(paymentId);

      expect(parties.lockForUpdate).toHaveBeenCalledWith(partyId, transactionRunner.client);
      expect(repository.lockAccountForUpdate).toHaveBeenCalledWith(
        accountId,
        transactionRunner.client,
      );
      expect(repository.insertTreasuryTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          txnType: 'CASH_IN',
          amountSigned: '100.0000',
          balanceAfter: '1100.0000',
          refType: 'PAYMENT',
          refId: paymentId,
        }),
        transactionRunner.client,
      );
      expect(parties.adjustBalance).toHaveBeenCalledWith(partyId, '-100', transactionRunner.client);
      expect(repository.markPaymentPosted).toHaveBeenCalledWith(
        paymentId,
        transactionRunner.client,
      );
      expect(result.payment.status).toBe('POSTED');
    });

    it('appends a CASH_OUT ledger row for outbound payments', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(
        payment({ direction: 'OUT', partyId: null }),
      );
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.insertTreasuryTransaction.mockResolvedValue(
        treasuryTransaction({
          txnType: 'CASH_OUT',
          amountSigned: '-100.0000',
          balanceAfter: '900.0000',
        }),
      );
      repository.markPaymentPosted.mockResolvedValue(
        payment({ direction: 'OUT', status: 'POSTED' }),
      );

      await service.postPayment(paymentId);

      expect(repository.insertTreasuryTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          txnType: 'CASH_OUT',
          amountSigned: '-100.0000',
          balanceAfter: '900.0000',
        }),
        transactionRunner.client,
      );
      expect(parties.adjustBalance).not.toHaveBeenCalled();
    });

    it('throws InsufficientBalanceException for outbound payments beyond the account balance', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(
        payment({ direction: 'OUT', partyId: null }),
      );
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.lockAccountForUpdate.mockResolvedValue({ ...account, currentBalance: '50.0000' });

      await expect(service.postPayment(paymentId)).rejects.toBeInstanceOf(
        InsufficientBalanceException,
      );
      expect(repository.insertTreasuryTransaction).not.toHaveBeenCalled();
      expect(repository.markPaymentPosted).not.toHaveBeenCalled();
    });

    it('rejects posting a payment that is not DRAFT', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment({ status: 'POSTED' }));

      await expect(service.postPayment(paymentId)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertTreasuryTransaction).not.toHaveBeenCalled();
    });

    it('throws EntityNotFoundException for an unknown payment', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(null);

      await expect(service.postPayment(paymentId)).rejects.toBeInstanceOf(EntityNotFoundException);
    });

    it('compares allocation totals exactly without floating-point drift', async () => {
      repository.lockPaymentForUpdate.mockResolvedValue(payment({ amount: '0.3000' }));
      repository.listAllocationsByPaymentId.mockResolvedValue([
        allocation({ allocatedAmount: '0.1000' }),
        allocation({ id: '0b9c1e5a-8888-4888-8888-888888888888', allocatedAmount: '0.2000' }),
      ]);
      repository.insertTreasuryTransaction.mockResolvedValue(treasuryTransaction());
      repository.markPaymentPosted.mockResolvedValue(payment({ status: 'POSTED' }));

      await expect(service.postPayment(paymentId)).resolves.toBeDefined();
    });

    it('reuses an externally provided TransactionContext', async () => {
      const externalClient = { query: jest.fn() } as unknown as PoolClient;
      const externalContext: TransactionContext = { id: 'external-tx', client: externalClient };
      repository.lockPaymentForUpdate.mockResolvedValue(payment());
      repository.listAllocationsByPaymentId.mockResolvedValue([]);
      repository.insertTreasuryTransaction.mockResolvedValue(treasuryTransaction());
      repository.markPaymentPosted.mockResolvedValue(payment({ status: 'POSTED' }));

      await service.postPayment(paymentId, externalContext);

      expect(transactionRunner.contexts).toHaveLength(0);
      expect(repository.lockPaymentForUpdate).toHaveBeenCalledWith(paymentId, externalClient);
    });
  });

  describe('postExpense', () => {
    it('appends a CASH_OUT ledger row and marks the expense POSTED', async () => {
      repository.lockExpenseForUpdate.mockResolvedValue(expense());
      repository.insertTreasuryTransaction.mockResolvedValue(
        treasuryTransaction({
          txnType: 'CASH_OUT',
          amountSigned: '-50.0000',
          balanceAfter: '950.0000',
          refType: 'EXPENSE',
          refId: expenseId,
        }),
      );
      repository.markExpensePosted.mockResolvedValue(
        expense({ status: 'POSTED', postedAt: timestamp }),
      );

      const result = await service.postExpense(expenseId);

      expect(repository.insertTreasuryTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          txnType: 'CASH_OUT',
          amountSigned: '-50.0000',
          balanceAfter: '950.0000',
          refType: 'EXPENSE',
          refId: expenseId,
        }),
        transactionRunner.client,
      );
      expect(result.expense.status).toBe('POSTED');
    });

    it('throws InsufficientBalanceException when the account cannot cover the expense', async () => {
      repository.lockExpenseForUpdate.mockResolvedValue(expense());
      repository.lockAccountForUpdate.mockResolvedValue({ ...account, currentBalance: '10.0000' });

      await expect(service.postExpense(expenseId)).rejects.toBeInstanceOf(
        InsufficientBalanceException,
      );
      expect(repository.insertTreasuryTransaction).not.toHaveBeenCalled();
    });
  });

  describe('createExpense', () => {
    it('normalizes the amount and trims the category', async () => {
      repository.insertExpense.mockResolvedValue(expense());

      await service.createExpense({
        accountId,
        category: '  Rent  ',
        amount: '50',
        expenseDate: '2026-01-01',
        createdBy,
      });

      expect(repository.insertExpense).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'Rent', amount: '50.0000' }),
        transactionRunner.client,
      );
    });
  });
});
