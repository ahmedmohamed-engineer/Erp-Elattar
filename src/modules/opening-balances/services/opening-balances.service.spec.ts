import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { AuditService } from '../../audit/services/audit.service';
import { InventoryService } from '../../inventory/services/inventory.service';
import { PartiesService } from '../../parties/services/parties.service';
import { TreasuryService } from '../../treasury/services/treasury.service';
import type { OpeningBalanceRecord } from '../opening-balances.types';
import {
  OpeningBalancesRepository,
  type NewOpeningBalancePartyLine,
  type NewOpeningBalanceStockLine,
  type NewOpeningBalanceTreasuryLine,
} from '../repositories/opening-balances.repository';
import { OpeningBalancesService } from './opening-balances.service';

type Mocked<T> = { [K in keyof T]: jest.Mock };

type RepositoryMethods = Pick<
  OpeningBalancesRepository,
  | 'insertOpeningBalance'
  | 'lockById'
  | 'findById'
  | 'findReversalId'
  | 'listStockLines'
  | 'listPartyLines'
  | 'listTreasuryLines'
  | 'insertStockLine'
  | 'insertPartyLine'
  | 'insertTreasuryLine'
  | 'listPostedPartyBalanceImpacts'
  | 'listTreasuryReconciliationRows'
  | 'listTreasuryOrphanRows'
>;
type InventoryMethods = Pick<
  InventoryService,
  'recordOpeningBalanceLine' | 'reverseOpeningBalanceMovement'
>;
type PartyMethods = Pick<PartiesService, 'lockForUpdate' | 'adjustBalance'>;
type TreasuryMethods = Pick<TreasuryService, 'postOpeningBalanceLine'>;

const NOW = new Date('2026-01-01T00:00:00.000Z');
const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const RECORD_ID = '00000000-0000-4000-8000-000000000010';
const LINE_ID = '00000000-0000-4000-8000-000000000020';
const WAREHOUSE_ID = '00000000-0000-4000-8000-000000000030';
const ITEM_ID = '00000000-0000-4000-8000-000000000040';
const BATCH_ID = '00000000-0000-4000-8000-000000000050';
const UOM_ID = '00000000-0000-4000-8000-000000000060';
const MOVEMENT_ID = '00000000-0000-4000-8000-000000000070';
const CUSTOMER_ID = '00000000-0000-4000-8000-000000000080';
const SUPPLIER_ID = '00000000-0000-4000-8000-000000000090';
const ACCOUNT_ID = '00000000-0000-4000-8000-000000000100';
const TRANSACTION_ID = '00000000-0000-4000-8000-000000000110';

function party(
  id: string,
  type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH',
): {
  id: string;
  code: string;
  type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  name: string;
  phone: string | null;
  creditLimit: string | null;
  currentBalance: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id,
    code: id,
    type,
    name: id,
    phone: null,
    creditLimit: null,
    currentBalance: '0.0000',
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function header(overrides: Partial<OpeningBalanceRecord> = {}): OpeningBalanceRecord {
  return {
    id: RECORD_ID,
    docNo: 'OB-000001',
    effectiveDate: '2026-01-01',
    status: 'POSTED',
    createdBy: ACTOR_ID,
    postedAt: NOW,
    notes: null,
    reversesOpeningBalanceId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('OpeningBalancesService', () => {
  let repository: Mocked<RepositoryMethods>;
  let inventoryService: Mocked<InventoryMethods>;
  let partiesService: Mocked<PartyMethods>;
  let treasuryService: Mocked<TreasuryMethods>;
  let auditService: Mocked<AuditService>;
  let service: OpeningBalancesService;

  beforeEach(async () => {
    repository = {
      insertOpeningBalance: jest.fn(),
      lockById: jest.fn(),
      findById: jest.fn(),
      findReversalId: jest.fn(),
      listStockLines: jest.fn(),
      listPartyLines: jest.fn(),
      listTreasuryLines: jest.fn(),
      insertStockLine: jest.fn(),
      insertPartyLine: jest.fn(),
      insertTreasuryLine: jest.fn(),
      listPostedPartyBalanceImpacts: jest.fn(),
      listTreasuryReconciliationRows: jest.fn(),
      listTreasuryOrphanRows: jest.fn(),
    };
    inventoryService = {
      recordOpeningBalanceLine: jest.fn(),
      reverseOpeningBalanceMovement: jest.fn(),
    };
    partiesService = {
      lockForUpdate: jest.fn(),
      adjustBalance: jest.fn(),
    };
    treasuryService = {
      postOpeningBalanceLine: jest.fn(),
    };
    auditService = {
      record: jest.fn(),
    };
    class FakeTransactionRunner implements TransactionRunner {
      async run<T>(
        work: (tx: TransactionContext) => Promise<T>,
        _options?: TransactionOptions,
      ): Promise<T> {
        return await work({
          id: 'tx-1',
          client: {} as PoolClient,
          actorId: ACTOR_ID,
          allowActorFallback: false,
        });
      }
    }

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OpeningBalancesService,
        { provide: OpeningBalancesRepository, useValue: repository },
        { provide: InventoryService, useValue: inventoryService },
        { provide: PartiesService, useValue: partiesService },
        { provide: TreasuryService, useValue: treasuryService },
        { provide: AuditService, useValue: auditService },
        { provide: TRANSACTION_RUNNER, useValue: new FakeTransactionRunner() },
      ],
    }).compile();
    service = module.get<OpeningBalancesService>(OpeningBalancesService);

    repository.insertStockLine.mockImplementation((input: NewOpeningBalanceStockLine) =>
      Promise.resolve({
        ...input,
        reversesLineId: input.reversesLineId ?? null,
        createdAt: NOW,
      }),
    );
    repository.insertPartyLine.mockImplementation((input: NewOpeningBalancePartyLine) =>
      Promise.resolve({
        ...input,
        reversesLineId: input.reversesLineId ?? null,
        createdAt: NOW,
      }),
    );
    repository.insertTreasuryLine.mockImplementation((input: NewOpeningBalanceTreasuryLine) =>
      Promise.resolve({
        ...input,
        reversesLineId: input.reversesLineId ?? null,
        createdAt: NOW,
      }),
    );
  });

  function createDto() {
    return {
      effectiveDate: '2026-01-01',
      notes: '  Opening  ',
      stockLines: [
        {
          warehouseId: WAREHOUSE_ID,
          itemId: ITEM_ID,
          batchNumber: 'B1',
          uomId: UOM_ID,
          quantity: '2',
          unitCost: '5',
        },
      ],
      partyLines: [
        { partyId: CUSTOMER_ID, direction: 'RECEIVABLE' as const, amount: '100' },
        { partyId: SUPPLIER_ID, direction: 'PAYABLE' as const, amount: '40' },
      ],
      treasuryLines: [
        { accountId: ACCOUNT_ID, direction: 'IN' as const, amount: '250' },
        { accountId: ACCOUNT_ID, direction: 'OUT' as const, amount: '50' },
      ],
    };
  }

  it('creates a posted opening balance with inventory, party, treasury, and audit effects', async () => {
    const savedHeader = header({ notes: 'Opening' });
    repository.insertOpeningBalance.mockResolvedValue(savedHeader);
    inventoryService.recordOpeningBalanceLine.mockResolvedValue({
      movement: {
        id: MOVEMENT_ID,
        movementType: 'OPENING_BALANCE',
        refType: 'OPENING_BALANCE',
        refId: RECORD_ID,
        sourceLineId: LINE_ID,
        itemId: ITEM_ID,
        warehouseId: WAREHOUSE_ID,
        batchId: BATCH_ID,
        qtyChange: '24.000000',
        costSnapshot: '5.000000',
        balanceAfter: '24.000000',
        reversesMovementId: null,
        createdBy: ACTOR_ID,
        createdAt: NOW,
      },
      uomId: UOM_ID,
      enteredQty: '2.000000',
      baseQty: '24.000000',
      unitCost: '5.000000',
    });
    partiesService.lockForUpdate.mockImplementation((partyId: string) =>
      Promise.resolve(party(partyId, partyId === CUSTOMER_ID ? 'CUSTOMER' : 'SUPPLIER')),
    );
    partiesService.adjustBalance.mockResolvedValue(party(CUSTOMER_ID, 'CUSTOMER'));
    treasuryService.postOpeningBalanceLine
      .mockResolvedValueOnce({
        id: TRANSACTION_ID,
        accountId: ACCOUNT_ID,
        txnType: 'CASH_IN',
        amountSigned: '250.0000',
        balanceAfter: '250.0000',
        refType: 'OPENING_BALANCE',
        refId: RECORD_ID,
        sourceLineId: LINE_ID,
        reversesTransactionId: null,
        createdBy: ACTOR_ID,
        createdAt: NOW,
      })
      .mockResolvedValueOnce({
        id: '00000000-0000-4000-8000-000000000111',
        accountId: ACCOUNT_ID,
        txnType: 'CASH_OUT',
        amountSigned: '-50.0000',
        balanceAfter: '200.0000',
        refType: 'OPENING_BALANCE',
        refId: RECORD_ID,
        sourceLineId: LINE_ID,
        reversesTransactionId: null,
        createdBy: ACTOR_ID,
        createdAt: NOW,
      });

    const result = await service.createOpeningBalance(createDto());

    expect(savedHeader).toMatchObject({ status: 'POSTED', notes: 'Opening' });
    expect(result.stockLines[0]).toMatchObject({
      movementId: MOVEMENT_ID,
      batchId: BATCH_ID,
      enteredQty: '2.000000',
      baseQty: '24.000000',
      unitCost: '5.000000',
    });
    expect(result.partyLines[0]).toMatchObject({
      partyId: CUSTOMER_ID,
      direction: 'RECEIVABLE',
      amount: '100.0000',
    });
    expect(result.partyLines[1]).toMatchObject({
      partyId: SUPPLIER_ID,
      direction: 'PAYABLE',
      amount: '40.0000',
    });
    expect(partiesService.adjustBalance).toHaveBeenCalledWith(
      CUSTOMER_ID,
      '100.0000',
      expect.anything(),
    );
    expect(partiesService.adjustBalance).toHaveBeenCalledWith(
      SUPPLIER_ID,
      '-40.0000',
      expect.anything(),
    );
    expect(treasuryService.postOpeningBalanceLine).toHaveBeenCalledTimes(2);
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'opening_balance',
        entityId: RECORD_ID,
        action: 'OPENING_BALANCE_POSTED',
        userId: ACTOR_ID,
      }),
      expect.anything(),
    );
  });

  it('rejects a document with no lines before writing anything', async () => {
    await expect(service.createOpeningBalance({ effectiveDate: '2026-01-01' })).rejects.toThrow(
      DomainValidationException,
    );
    expect(repository.insertOpeningBalance).not.toHaveBeenCalled();
  });

  it('rejects a party type that cannot carry the requested direction', async () => {
    repository.insertOpeningBalance.mockResolvedValue(header());
    inventoryService.recordOpeningBalanceLine.mockResolvedValue({
      movement: {
        id: MOVEMENT_ID,
        movementType: 'OPENING_BALANCE',
        refType: 'OPENING_BALANCE',
        refId: RECORD_ID,
        sourceLineId: LINE_ID,
        itemId: ITEM_ID,
        warehouseId: WAREHOUSE_ID,
        batchId: BATCH_ID,
        qtyChange: '24.000000',
        costSnapshot: '5.000000',
        balanceAfter: '24.000000',
        reversesMovementId: null,
        createdBy: ACTOR_ID,
        createdAt: NOW,
      },
      uomId: UOM_ID,
      enteredQty: '2.000000',
      baseQty: '24.000000',
      unitCost: '5.000000',
    });
    partiesService.lockForUpdate.mockResolvedValue(party(SUPPLIER_ID, 'SUPPLIER'));

    await expect(
      service.createOpeningBalance({
        partyLines: [{ partyId: SUPPLIER_ID, direction: 'RECEIVABLE', amount: '100' }],
      }),
    ).rejects.toThrow(DomainValidationException);
    expect(partiesService.adjustBalance).not.toHaveBeenCalled();
    expect(treasuryService.postOpeningBalanceLine).not.toHaveBeenCalled();
  });

  it('returns a missing opening balance error on GET', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(service.getOpeningBalance(RECORD_ID)).rejects.toThrow(EntityNotFoundException);
  });

  it('reverses every line with mirrored directions and reversal references', async () => {
    const original = header();
    repository.lockById.mockResolvedValue(original);
    repository.findReversalId.mockResolvedValue(null);
    repository.listStockLines.mockResolvedValue([
      {
        id: LINE_ID,
        openingBalanceId: RECORD_ID,
        lineNo: 1,
        warehouseId: WAREHOUSE_ID,
        itemId: ITEM_ID,
        batchId: BATCH_ID,
        uomId: UOM_ID,
        enteredQty: '2.000000',
        baseQty: '24.000000',
        unitCost: '5.000000',
        movementId: MOVEMENT_ID,
        reversesLineId: null,
        createdAt: NOW,
      },
    ]);
    repository.listPartyLines.mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000201',
        openingBalanceId: RECORD_ID,
        lineNo: 1,
        partyId: CUSTOMER_ID,
        direction: 'RECEIVABLE',
        amount: '100.0000',
        reversesLineId: null,
        createdAt: NOW,
      },
    ]);
    repository.listTreasuryLines.mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000301',
        openingBalanceId: RECORD_ID,
        lineNo: 1,
        accountId: ACCOUNT_ID,
        direction: 'IN',
        amount: '250.0000',
        transactionId: TRANSACTION_ID,
        reversesLineId: null,
        createdAt: NOW,
      },
    ]);
    const reversal = header({
      id: '00000000-0000-4000-8000-000000000002',
      docNo: 'OB-000002',
      notes: 'Reversal of OB-000001',
      reversesOpeningBalanceId: RECORD_ID,
    });
    repository.insertOpeningBalance.mockResolvedValue(reversal);
    inventoryService.reverseOpeningBalanceMovement.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000071',
      movementType: 'REVERSAL_OUT',
      refType: 'OPENING_BALANCE',
      refId: reversal.id,
      sourceLineId: LINE_ID,
      itemId: ITEM_ID,
      warehouseId: WAREHOUSE_ID,
      batchId: BATCH_ID,
      qtyChange: '-24.000000',
      costSnapshot: '5.000000',
      balanceAfter: '0.000000',
      reversesMovementId: MOVEMENT_ID,
      createdBy: ACTOR_ID,
      createdAt: NOW,
    });
    partiesService.lockForUpdate.mockResolvedValue(party(CUSTOMER_ID, 'CUSTOMER'));
    partiesService.adjustBalance.mockResolvedValue(party(CUSTOMER_ID, 'CUSTOMER'));
    treasuryService.postOpeningBalanceLine.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000112',
      accountId: ACCOUNT_ID,
      txnType: 'CASH_OUT',
      amountSigned: '-250.0000',
      balanceAfter: '0.0000',
      refType: 'OPENING_BALANCE',
      refId: reversal.id,
      sourceLineId: LINE_ID,
      reversesTransactionId: TRANSACTION_ID,
      createdBy: ACTOR_ID,
      createdAt: NOW,
    });

    const result = await service.reverseOpeningBalance(RECORD_ID, { createdBy: ACTOR_ID });

    expect(result.partyLines[0]).toMatchObject({
      direction: 'PAYABLE',
      amount: '100.0000',
      reversesLineId: '00000000-0000-4000-8000-000000000201',
    });
    expect(result.treasuryLines[0]).toMatchObject({
      direction: 'OUT',
      amount: '250.0000',
      reversesLineId: '00000000-0000-4000-8000-000000000301',
    });
    expect(treasuryService.postOpeningBalanceLine).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: 'OUT',
        reversesTransactionId: TRANSACTION_ID,
        refId: reversal.id,
      }),
      expect.anything(),
    );
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'OPENING_BALANCE_REVERSED', entityId: reversal.id }),
      expect.anything(),
    );
  });

  it('rejects duplicate reversals and reversal-of-reversal records', async () => {
    repository.lockById.mockResolvedValue(header());
    repository.findReversalId.mockResolvedValue('existing');
    await expect(service.reverseOpeningBalance(RECORD_ID, { createdBy: ACTOR_ID })).rejects.toThrow(
      DomainValidationException,
    );

    repository.lockById.mockResolvedValue(header({ reversesOpeningBalanceId: RECORD_ID }));
    await expect(service.reverseOpeningBalance(RECORD_ID, { createdBy: ACTOR_ID })).rejects.toThrow(
      DomainValidationException,
    );
  });

  it('reports opening treasury mismatches and orphan transactions', async () => {
    repository.listTreasuryReconciliationRows.mockResolvedValue([
      {
        lineId: LINE_ID,
        openingBalanceId: RECORD_ID,
        lineNo: 1,
        accountId: ACCOUNT_ID,
        direction: 'IN',
        amount: '250.0000',
        transactionId: TRANSACTION_ID,
        transactionRefType: 'PAYMENT',
        transactionRefId: 'other',
        transactionAccountId: 'other-account',
        transactionAmountSigned: '-250.0000',
        transactionSourceLineId: 'other-line',
        transactionTxnType: 'CASH_OUT',
        transactionReversesId: null,
      },
    ]);
    repository.listTreasuryOrphanRows.mockResolvedValue([
      { transactionId: 'orphan', refId: RECORD_ID, sourceLineId: null },
    ]);

    const discrepancies = await service.reconcileTreasuryDocuments();

    expect(discrepancies.length).toBeGreaterThanOrEqual(2);
    expect(discrepancies.every((item) => item.check === 'treasury_documents')).toBe(true);
    expect(discrepancies.some((item) => item.entityType === 'treasury_transaction')).toBe(true);
  });
});
