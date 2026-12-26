import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  InsufficientStockException,
  InvalidQuantityException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { AuditService } from '../../audit/services/audit.service';
import { CatalogService } from '../../catalog/services/catalog.service';
import type { InventoryBatchRecord } from '../inventory.types';
import { StockTransferRepository } from '../repositories/stock-transfer.repository';
import type { StockTransferLineRecord, StockTransferRecord } from '../stock-transfer.types';
import { InventoryService } from './inventory.service';
import { StockTransferService } from './stock-transfer.service';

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
    return work(context);
  }
}

type Mocked<T> = { [K in keyof T]: jest.Mock };
type CatalogItem = Awaited<ReturnType<CatalogService['getItem']>>;

const fromWarehouseId = '0b9c1e5a-1111-4111-8111-111111111111';
const toWarehouseId = '0b9c1e5a-2222-4222-8222-222222222222';
const itemId = '0b9c1e5a-3333-4333-8333-333333333333';
const uomId = '0b9c1e5a-4444-4444-8444-444444444444';
const userId = '0b9c1e5a-5555-4555-8555-555555555555';
const transferId = '0b9c1e5a-6666-4666-8666-666666666666';
const reversalId = '0b9c1e5a-7777-4777-8777-777777777777';
const sourceBatchId = '0b9c1e5a-8888-4888-8888-888888888888';
const sourceBatchBId = '0b9c1e5a-9999-4999-8999-999999999999';
const destBatchId = '0b9c1e5a-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const lineId = '0b9c1e5a-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const lineBId = '0b9c1e5a-cccc-4ccc-8ccc-cccccccccccc';
const timestamp = new Date('2026-01-01T00:00:00.000Z');

const item: CatalogItem = {
  id: itemId,
  categoryId: '0b9c1e5a-dddd-4ddd-8ddd-dddddddddddd',
  baseUomId: uomId,
  sku: 'SKU-1',
  nameAr: 'صنف',
  nameEn: null,
  itemType: 'STOCKED',
  minStockAlert: null,
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const sourceBatch: InventoryBatchRecord = {
  id: sourceBatchId,
  warehouseId: fromWarehouseId,
  itemId,
  batchNumber: 'LOT-A',
  unitCost: '5.000000',
  initialQty: '100.000000',
  remainingQty: '100.000000',
  productionDate: null,
  expiryDate: '2026-06-01',
  status: 'ACTIVE',
  receivedAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const sourceBatchB: InventoryBatchRecord = {
  ...sourceBatch,
  id: sourceBatchBId,
  batchNumber: 'LOT-B',
  remainingQty: '50.000000',
};

const destBatch: InventoryBatchRecord = {
  ...sourceBatch,
  id: destBatchId,
  warehouseId: toWarehouseId,
  remainingQty: '0.000000',
};

function transferRecord(overrides: Partial<StockTransferRecord> = {}): StockTransferRecord {
  return {
    id: transferId,
    docNo: 'TR-0001',
    fromWarehouseId,
    toWarehouseId,
    status: 'DRAFT',
    createdBy: userId,
    postedAt: null,
    notes: null,
    reversesTransferId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function transferLine(overrides: Partial<StockTransferLineRecord> = {}): StockTransferLineRecord {
  return {
    id: lineId,
    transferId,
    itemId,
    sourceBatchId,
    destBatchId: null,
    baseQty: '10.000000',
    lineNo: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function createRepositoryMock(): Mocked<StockTransferRepository> {
  return {
    insertTransfer: jest.fn(),
    insertLine: jest.fn(),
    findById: jest.fn(),
    lockForUpdate: jest.fn(),
    listLines: jest.fn(),
    setLineDestBatch: jest.fn(),
    markPosted: jest.fn(),
    findReversalId: jest.fn(),
  };
}

function createInventoryMock(): Mocked<InventoryService> {
  return {
    createWarehouse: jest.fn(),
    listWarehouses: jest.fn(),
    updateWarehouse: jest.fn(),
    getWarehouse: jest.fn(),
    getActiveWarehouse: jest.fn(),
    lockActiveWarehouse: jest.fn(),
    listBatches: jest.fn(),
    getBatch: jest.fn(),
    lockBatch: jest.fn(),
    recordInbound: jest.fn(),
    recordSalesReturnInbound: jest.fn(),
    issueStockFefo: jest.fn(),
    issueFromBatch: jest.fn(),
    reverseMovement: jest.fn(),
    adjustStock: jest.fn(),
    findOrCreateTransferDestinationBatch: jest.fn(),
    recordTransferInbound: jest.fn(),
    findOrCreateRepackOutputBatch: jest.fn(),
    recordRepackInbound: jest.fn(),
    reconcileBatches: jest.fn(),
    recordOpeningBalanceLine: jest.fn(),
    reverseOpeningBalanceMovement: jest.fn(),
  };
}

function createCatalogMock(): Mocked<CatalogService> {
  return {
    getItem: jest.fn(),
    listItems: jest.fn(),
    updateItem: jest.fn(),
    getConversionFactor: jest.fn(),
    getConversionFactorByUom: jest.fn(),
    listCategories: jest.fn(),
    getCategory: jest.fn(),
    createCategory: jest.fn(),
    updateCategory: jest.fn(),
    listUoms: jest.fn(),
    getUom: jest.fn(),
    createUom: jest.fn(),
    updateUom: jest.fn(),
    createItem: jest.fn(),
    addItemUom: jest.fn(),
  };
}

describe('StockTransferService', () => {
  let service: StockTransferService;
  let repository: Mocked<StockTransferRepository>;
  let inventory: Mocked<InventoryService>;
  let catalog: Mocked<CatalogService>;
  let audit: Mocked<AuditService>;
  let transactionRunner: FakeTransactionRunner;

  beforeEach(async () => {
    repository = createRepositoryMock();
    inventory = createInventoryMock();
    catalog = createCatalogMock();
    audit = { record: jest.fn() };
    transactionRunner = new FakeTransactionRunner();

    catalog.getItem.mockResolvedValue(item);
    inventory.getActiveWarehouse.mockResolvedValue({ id: fromWarehouseId });
    inventory.lockActiveWarehouse.mockResolvedValue({ id: fromWarehouseId });
    inventory.getBatch.mockResolvedValue(sourceBatch);
    inventory.lockBatch.mockResolvedValue(sourceBatch);
    inventory.findOrCreateTransferDestinationBatch.mockResolvedValue(destBatch);
    inventory.issueFromBatch.mockResolvedValue({ id: 'movement-out' });
    inventory.recordTransferInbound.mockResolvedValue({ id: 'movement-in' });
    repository.lockForUpdate.mockResolvedValue(transferRecord());
    repository.listLines.mockResolvedValue([transferLine()]);
    repository.setLineDestBatch.mockResolvedValue(transferLine({ destBatchId: destBatchId }));
    repository.markPosted.mockResolvedValue(
      transferRecord({ status: 'POSTED', postedAt: timestamp }),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StockTransferService,
        { provide: StockTransferRepository, useValue: repository },
        { provide: InventoryService, useValue: inventory },
        { provide: CatalogService, useValue: catalog },
        { provide: AuditService, useValue: audit },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<StockTransferService>(StockTransferService);
  });

  describe('createTransfer', () => {
    it('creates a DRAFT transfer, converts UoM to base quantity, and audits', async () => {
      repository.insertTransfer.mockResolvedValue(transferRecord());
      repository.insertLine.mockResolvedValue(transferLine({ baseQty: '1500.000000' }));
      catalog.getConversionFactorByUom.mockResolvedValue('1000');

      const result = await service.createTransfer({
        fromWarehouseId,
        toWarehouseId,
        createdBy: userId,
        notes: '  branch restock  ',
        lines: [{ itemId, sourceBatchId, quantity: '1.5', uomId }],
      });

      expect(inventory.getActiveWarehouse).toHaveBeenCalledWith(fromWarehouseId, expect.anything());
      expect(inventory.getActiveWarehouse).toHaveBeenCalledWith(toWarehouseId, expect.anything());
      expect(catalog.getConversionFactorByUom).toHaveBeenCalledWith(
        itemId,
        uomId,
        expect.anything(),
      );
      expect(repository.insertTransfer).toHaveBeenCalledWith(
        expect.objectContaining({
          fromWarehouseId,
          toWarehouseId,
          createdBy: userId,
          notes: 'branch restock',
          reversesTransferId: null,
        }),
        expect.anything(),
      );
      expect(repository.insertLine).toHaveBeenCalledWith(
        expect.objectContaining({
          transferId,
          itemId,
          sourceBatchId,
          baseQty: '1500.000000',
          lineNo: 1,
        }),
        expect.anything(),
      );
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
      expect(inventory.recordTransferInbound).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'stock_transfer',
          entityId: transferId,
          action: 'STOCK_TRANSFER_CREATED',
        }),
        expect.anything(),
      );
      expect(result.transfer.id).toBe(transferId);
      expect(result.lines).toHaveLength(1);
    });

    it('rejects identical source and destination warehouses', async () => {
      await expect(
        service.createTransfer({
          fromWarehouseId,
          toWarehouseId: fromWarehouseId,
          createdBy: userId,
          lines: [{ itemId, sourceBatchId, quantity: '1' }],
        }),
      ).rejects.toThrow(DomainValidationException);
      expect(repository.insertTransfer).not.toHaveBeenCalled();
    });

    it('rejects a source batch from another warehouse', async () => {
      inventory.getBatch.mockResolvedValue({ ...sourceBatch, warehouseId: toWarehouseId });
      await expect(
        service.createTransfer({
          fromWarehouseId,
          toWarehouseId,
          createdBy: userId,
          lines: [{ itemId, sourceBatchId, quantity: '1' }],
        }),
      ).rejects.toThrow(DomainValidationException);
      expect(repository.insertTransfer).not.toHaveBeenCalled();
    });

    it('rejects non-positive quantities', async () => {
      await expect(
        service.createTransfer({
          fromWarehouseId,
          toWarehouseId,
          createdBy: userId,
          lines: [{ itemId, sourceBatchId, quantity: '0' }],
        }),
      ).rejects.toThrow(InvalidQuantityException);
      expect(repository.insertTransfer).not.toHaveBeenCalled();
    });
  });

  describe('postTransfer', () => {
    it('locks resources in deterministic order, posts movements, and audits', async () => {
      repository.listLines.mockResolvedValue([
        transferLine({
          id: lineId,
          sourceBatchId,
          baseQty: '10.000000',
        }),
        transferLine({
          id: lineBId,
          sourceBatchId: sourceBatchBId,
          baseQty: '20.000000',
          lineNo: 2,
        }),
      ]);
      inventory.lockBatch.mockImplementation((id: string) =>
        id === sourceBatchId ? sourceBatch : sourceBatchB,
      );
      inventory.findOrCreateTransferDestinationBatch.mockImplementation(
        (input: { sourceBatch: InventoryBatchRecord; quantity: string }) => ({
          ...destBatch,
          id: input.sourceBatch.id === sourceBatchId ? destBatchId : 'dest-batch-b',
          batchNumber: input.sourceBatch.batchNumber,
          unitCost: input.sourceBatch.unitCost,
        }),
      );
      repository.setLineDestBatch.mockImplementation((id: string, destId: string) =>
        transferLine({
          id,
          destBatchId: destId,
          sourceBatchId: id === lineId ? sourceBatchId : sourceBatchBId,
        }),
      );

      const result = await service.postTransfer(transferId);

      expect(repository.lockForUpdate).toHaveBeenCalledWith(transferId, expect.anything());
      expect(inventory.lockActiveWarehouse.mock.calls).toEqual([
        [fromWarehouseId, expect.anything()],
        [toWarehouseId, expect.anything()],
      ]);
      expect(inventory.lockBatch.mock.calls).toEqual([
        [sourceBatchId, expect.anything()],
        [sourceBatchBId, expect.anything()],
      ]);
      expect(inventory.findOrCreateTransferDestinationBatch).toHaveBeenCalledTimes(2);
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId: fromWarehouseId,
          itemId,
          batchId: sourceBatchId,
          quantity: '10.000000',
          movementType: 'TRANSFER_OUT',
          refId: transferId,
          sourceLineId: lineId,
          createdBy: userId,
        }),
        expect.anything(),
      );
      expect(inventory.recordTransferInbound).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId: toWarehouseId,
          itemId,
          destinationBatchId: destBatchId,
          quantity: '10.000000',
          unitCost: sourceBatch.unitCost,
          refId: transferId,
          sourceLineId: lineId,
          createdBy: userId,
        }),
        expect.anything(),
      );
      const outboundOrder = inventory.issueFromBatch.mock.invocationCallOrder[0] ?? 0;
      const inboundOrder = inventory.recordTransferInbound.mock.invocationCallOrder[0] ?? 0;
      expect(outboundOrder).toBeLessThan(inboundOrder);
      expect(repository.markPosted).toHaveBeenCalledWith(transferId, expect.anything());
      expect(audit.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          entityType: 'stock_transfer',
          entityId: transferId,
          action: 'STOCK_TRANSFER_POSTED',
        }),
        expect.anything(),
      );
      expect(result.transfer.status).toBe('POSTED');
    });

    it('rejects cumulative shortage across lines on the same batch before creating layers', async () => {
      repository.listLines.mockResolvedValue([
        transferLine({ id: lineId, baseQty: '60.000000' }),
        transferLine({ id: lineBId, baseQty: '50.000000', lineNo: 2 }),
      ]);

      await expect(service.postTransfer(transferId)).rejects.toThrow(InsufficientStockException);

      expect(inventory.findOrCreateTransferDestinationBatch).not.toHaveBeenCalled();
      expect(repository.setLineDestBatch).not.toHaveBeenCalled();
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
      expect(inventory.recordTransferInbound).not.toHaveBeenCalled();
      expect(repository.markPosted).not.toHaveBeenCalled();
    });

    it('rejects non-DRAFT transfers', async () => {
      repository.lockForUpdate.mockResolvedValue(
        transferRecord({ status: 'POSTED', postedAt: timestamp }),
      );
      await expect(service.postTransfer(transferId)).rejects.toThrow(DomainValidationException);
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
    });

    it('rejects inactive or non-ACTIVE source batches', async () => {
      inventory.lockBatch.mockResolvedValue({ ...sourceBatch, status: 'QUARANTINED' });
      await expect(service.postTransfer(transferId)).rejects.toThrow(DomainValidationException);
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
    });
  });

  describe('reverseTransfer', () => {
    beforeEach(() => {
      repository.lockForUpdate.mockResolvedValue(
        transferRecord({ status: 'POSTED', postedAt: timestamp }),
      );
      repository.findReversalId.mockResolvedValue(null);
      repository.listLines.mockResolvedValue([
        transferLine({ destBatchId: destBatchId, baseQty: '10.000000' }),
      ]);
      inventory.lockBatch.mockResolvedValue({
        ...destBatch,
        remainingQty: '10.000000',
      });
      inventory.lockActiveWarehouse.mockImplementation((id: string) => ({ id }));
      repository.insertTransfer.mockResolvedValue(
        transferRecord({
          id: reversalId,
          docNo: 'TR-0002',
          fromWarehouseId: toWarehouseId,
          toWarehouseId: fromWarehouseId,
          reversesTransferId: transferId,
          status: 'DRAFT',
        }),
      );
      repository.insertLine.mockResolvedValue(
        transferLine({
          id: lineBId,
          transferId: reversalId,
          sourceBatchId: destBatchId,
        }),
      );
      inventory.findOrCreateTransferDestinationBatch.mockResolvedValue({
        ...sourceBatch,
        remainingQty: '0.000000',
      });
      repository.setLineDestBatch.mockResolvedValue(
        transferLine({
          id: lineBId,
          transferId: reversalId,
          sourceBatchId: destBatchId,
          destBatchId: sourceBatchId,
        }),
      );
      repository.markPosted.mockResolvedValue(
        transferRecord({
          id: reversalId,
          docNo: 'TR-0002',
          fromWarehouseId: toWarehouseId,
          toWarehouseId: fromWarehouseId,
          reversesTransferId: transferId,
          status: 'POSTED',
          postedAt: timestamp,
        }),
      );
    });

    it('creates and posts a linked reversal with swapped warehouses', async () => {
      const result = await service.reverseTransfer(transferId, {
        createdBy: userId,
        notes: 'wrong branch',
      });

      expect(repository.insertTransfer).toHaveBeenCalledWith(
        expect.objectContaining({
          fromWarehouseId: toWarehouseId,
          toWarehouseId: fromWarehouseId,
          reversesTransferId: transferId,
          notes: 'wrong branch',
          createdBy: userId,
        }),
        expect.anything(),
      );
      expect(repository.insertLine).toHaveBeenCalledWith(
        expect.objectContaining({
          transferId: reversalId,
          itemId,
          sourceBatchId: destBatchId,
          baseQty: '10.000000',
        }),
        expect.anything(),
      );
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId: toWarehouseId,
          batchId: destBatchId,
          movementType: 'TRANSFER_OUT',
          refId: reversalId,
        }),
        expect.anything(),
      );
      expect(inventory.recordTransferInbound).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId: fromWarehouseId,
          destinationBatchId: sourceBatchId,
          refId: reversalId,
        }),
        expect.anything(),
      );
      expect(audit.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          entityType: 'stock_transfer',
          entityId: reversalId,
          action: 'STOCK_TRANSFER_REVERSED',
        }),
        expect.anything(),
      );
      expect(result.transfer.id).toBe(reversalId);
      expect(result.transfer.reversesTransferId).toBe(transferId);
    });

    it('rejects a second reversal of the same transfer', async () => {
      repository.findReversalId.mockResolvedValue(reversalId);
      await expect(service.reverseTransfer(transferId, { createdBy: userId })).rejects.toThrow(
        DuplicateResourceException,
      );
      expect(repository.insertTransfer).not.toHaveBeenCalled();
    });

    it('rejects reversing a reversal', async () => {
      repository.lockForUpdate.mockResolvedValue(
        transferRecord({
          id: reversalId,
          status: 'POSTED',
          postedAt: timestamp,
          reversesTransferId: transferId,
        }),
      );
      await expect(service.reverseTransfer(reversalId, { createdBy: userId })).rejects.toThrow(
        DomainValidationException,
      );
      expect(repository.insertTransfer).not.toHaveBeenCalled();
    });

    it('rejects reversing a DRAFT transfer', async () => {
      repository.lockForUpdate.mockResolvedValue(transferRecord());
      await expect(service.reverseTransfer(transferId, { createdBy: userId })).rejects.toThrow(
        DomainValidationException,
      );
      expect(repository.insertTransfer).not.toHaveBeenCalled();
    });
  });

  it('throws EntityNotFoundException when fetching an unknown transfer', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(service.getTransfer(transferId)).rejects.toThrow();
  });
});
