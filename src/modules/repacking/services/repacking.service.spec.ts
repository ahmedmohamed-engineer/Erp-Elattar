import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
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
import type { InventoryBatchRecord } from '../../inventory/inventory.types';
import { InventoryService } from '../../inventory/services/inventory.service';
import { RepackOrderRepository } from '../repositories/repack-order.repository';
import type { RepackOrderLineRecord, RepackOrderRecord } from '../repacking.types';
import { RepackingService } from './repacking.service';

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

const warehouseId = '0b9c1e5a-1111-4111-8111-111111111111';
const itemId = '0b9c1e5a-3333-4333-8333-333333333333';
const itemBId = '0b9c1e5a-3333-4333-8333-333333333334';
const uomId = '0b9c1e5a-4444-4444-8444-444444444444';
const boxUomId = '0b9c1e5a-4444-4444-8444-444444444445';
const userId = '0b9c1e5a-5555-4555-8555-555555555555';
const orderId = '0b9c1e5a-6666-4666-8666-666666666666';
const reversalId = '0b9c1e5a-7777-4777-8777-777777777777';
const batchId = '0b9c1e5a-8888-4888-8888-888888888888';
const batchBId = '0b9c1e5a-9999-4999-8999-999999999999';
const destBatchId = '0b9c1e5a-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const lineId = '0b9c1e5a-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const lineBId = '0b9c1e5a-cccc-4ccc-8ccc-cccccccccccc';
const lineCId = '0b9c1e5a-dddd-4ddd-8ddd-dddddddddddd';
const reversalLineId = '0b9c1e5a-eeee-4eee-8eee-eeeeeeeeeeee';
const reversalLineBId = '0b9c1e5a-ffff-4fff-8fff-ffffffffffff';
const timestamp = new Date('2026-01-01T00:00:00.000Z');

const item: CatalogItem = {
  id: itemId,
  categoryId: '0b9c1e5a-eeee-4eee-8eee-eeeeeeeeeeee',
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
const itemB: CatalogItem = { ...item, id: itemBId, sku: 'SKU-2' };

function batch(overrides: Partial<InventoryBatchRecord> = {}): InventoryBatchRecord {
  return {
    id: batchId,
    warehouseId,
    itemId,
    batchNumber: 'LOT-A',
    unitCost: '5.000000',
    initialQty: '100.000000',
    remainingQty: '100.000000',
    productionDate: null,
    expiryDate: null,
    status: 'ACTIVE',
    receivedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function orderRecord(overrides: Partial<RepackOrderRecord> = {}): RepackOrderRecord {
  return {
    id: orderId,
    docNo: 'RP-000001',
    warehouseId,
    orderType: 'REPACK',
    wastageTreatment: 'EXPENSE',
    status: 'DRAFT',
    createdBy: userId,
    postedAt: null,
    notes: null,
    reversesRepackOrderId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function lineRecord(overrides: Partial<RepackOrderLineRecord> = {}): RepackOrderLineRecord {
  return {
    id: lineId,
    repackOrderId: orderId,
    direction: 'INPUT',
    itemId,
    batchId,
    uomId,
    enteredQty: '10.000000',
    baseQty: '10.000000',
    allocatedCost: null,
    lineNo: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function createRepositoryMock(): Mocked<RepackOrderRepository> {
  return {
    insertOrder: jest.fn(),
    insertLine: jest.fn(),
    findById: jest.fn(),
    lockForUpdate: jest.fn(),
    listLines: jest.fn(),
    findReversalId: jest.fn(),
    saveLinePosting: jest.fn(),
    markPosted: jest.fn(),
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

describe('RepackingService', () => {
  let service: RepackingService;
  let repository: Mocked<RepackOrderRepository>;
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

    catalog.getItem.mockImplementation((id: string) =>
      Promise.resolve(id === itemBId ? itemB : item),
    );
    inventory.getActiveWarehouse.mockResolvedValue({ id: warehouseId });
    inventory.lockActiveWarehouse.mockResolvedValue({ id: warehouseId, isActive: true });
    inventory.getBatch.mockResolvedValue(batch());
    inventory.lockBatch.mockResolvedValue(batch());
    inventory.issueFromBatch.mockResolvedValue({ id: 'movement-out' });
    inventory.recordRepackInbound.mockResolvedValue({ id: 'movement-in' });
    inventory.findOrCreateRepackOutputBatch.mockResolvedValue(
      batch({ id: destBatchId, remainingQty: '0.000000' }),
    );
    repository.insertOrder.mockResolvedValue(orderRecord());
    repository.insertLine.mockResolvedValue(lineRecord());
    repository.lockForUpdate.mockResolvedValue(orderRecord());
    repository.listLines.mockResolvedValue([
      lineRecord({ id: lineId, baseQty: '10.000000' }),
      lineRecord({
        id: lineBId,
        direction: 'OUTPUT',
        batchId: null,
        baseQty: '8.000000',
        lineNo: 2,
      }),
    ]);
    repository.findReversalId.mockResolvedValue(null);
    repository.saveLinePosting.mockImplementation((id: string, destinationBatchId: string) =>
      Promise.resolve(
        lineRecord({
          id,
          direction: 'OUTPUT',
          batchId: destinationBatchId,
          allocatedCost: '40.0000',
          lineNo: 2,
        }),
      ),
    );
    repository.markPosted.mockResolvedValue(orderRecord({ status: 'POSTED', postedAt: timestamp }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RepackingService,
        { provide: RepackOrderRepository, useValue: repository },
        { provide: InventoryService, useValue: inventory },
        { provide: CatalogService, useValue: catalog },
        { provide: AuditService, useValue: audit },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<RepackingService>(RepackingService);
  });

  describe('createOrder', () => {
    it('creates a DRAFT order, converts UoM, and creates no stock movements', async () => {
      repository.insertLine.mockImplementation(
        (input: { direction: 'INPUT' | 'OUTPUT'; baseQty: string; lineNo: number }) =>
          Promise.resolve(
            lineRecord({
              direction: input.direction,
              baseQty: input.baseQty,
              lineNo: input.lineNo,
            }),
          ),
      );
      catalog.getConversionFactorByUom.mockResolvedValue('12');

      const result = await service.createOrder({
        warehouseId,
        orderType: 'REPACK',
        wastageTreatment: 'EXPENSE',
        createdBy: userId,
        notes: '  repack  ',
        lines: [
          { direction: 'INPUT', itemId, batchId, uomId: boxUomId, quantity: '1' },
          { direction: 'OUTPUT', itemId, quantity: '2' },
        ],
      });

      expect(inventory.getActiveWarehouse).toHaveBeenCalledWith(warehouseId, expect.anything());
      expect(catalog.getConversionFactorByUom).toHaveBeenCalledWith(
        itemId,
        boxUomId,
        expect.anything(),
      );
      expect(repository.insertOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId,
          orderType: 'REPACK',
          wastageTreatment: 'EXPENSE',
          createdBy: userId,
          notes: 'repack',
          reversesRepackOrderId: null,
        }),
        expect.anything(),
      );
      expect(repository.insertLine).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ baseQty: '12.000000', allocatedCost: null, lineNo: 1 }),
        expect.anything(),
      );
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
      expect(inventory.recordRepackInbound).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'REPACK_ORDER_CREATED', entityType: 'repack_order' }),
        expect.anything(),
      );
      expect(result.order.status).toBe('DRAFT');
    });

    it('rejects missing input batch, output exceeding input, and non-positive quantities', async () => {
      await expect(
        service.createOrder({
          warehouseId,
          orderType: 'REPACK',
          wastageTreatment: 'EXPENSE',
          createdBy: userId,
          lines: [
            { direction: 'INPUT', itemId, quantity: '2' },
            { direction: 'OUTPUT', itemId, quantity: '1' },
          ],
        }),
      ).rejects.toThrow(DomainValidationException);

      await expect(
        service.createOrder({
          warehouseId,
          orderType: 'REPACK',
          wastageTreatment: 'EXPENSE',
          createdBy: userId,
          lines: [
            { direction: 'INPUT', itemId, batchId, quantity: '2' },
            { direction: 'OUTPUT', itemId, quantity: '3' },
          ],
        }),
      ).rejects.toThrow(DomainValidationException);

      await expect(
        service.createOrder({
          warehouseId,
          orderType: 'REPACK',
          wastageTreatment: 'EXPENSE',
          createdBy: userId,
          lines: [
            { direction: 'INPUT', itemId, batchId, quantity: '0' },
            { direction: 'OUTPUT', itemId, quantity: '1' },
          ],
        }),
      ).rejects.toThrow(InvalidQuantityException);
      expect(repository.insertOrder).not.toHaveBeenCalled();
    });
  });

  describe('postOrder', () => {
    it('allocates cost, records waste and output, and posts atomically', async () => {
      const inputA = batch({ id: batchId, remainingQty: '6.000000' });
      const inputB = batch({ id: batchBId, remainingQty: '4.000000' });
      const sourceBatch = batch({ id: destBatchId, remainingQty: '0.000000' });
      repository.listLines.mockResolvedValue([
        lineRecord({ id: lineId, batchId, baseQty: '6.000000', lineNo: 1 }),
        lineRecord({ id: lineBId, batchId: batchBId, baseQty: '4.000000', lineNo: 2 }),
        lineRecord({
          id: lineCId,
          direction: 'OUTPUT',
          batchId: null,
          baseQty: '8.000000',
          lineNo: 3,
        }),
      ]);
      inventory.lockBatch.mockImplementation((id: string) =>
        Promise.resolve(id === batchId ? inputA : id === batchBId ? inputB : sourceBatch),
      );
      inventory.findOrCreateRepackOutputBatch.mockResolvedValue(sourceBatch);
      repository.saveLinePosting.mockImplementation(
        (id: string, destinationBatchId: string, allocatedCost: string) =>
          Promise.resolve(
            lineRecord({
              id,
              direction: 'OUTPUT',
              batchId: destinationBatchId,
              allocatedCost,
              baseQty: '8.000000',
              lineNo: 3,
            }),
          ),
      );

      const result = await service.postOrder(orderId);

      expect(inventory.lockActiveWarehouse).toHaveBeenCalledWith(warehouseId, expect.anything());
      expect(inventory.lockBatch.mock.calls).toEqual([
        [batchId, expect.anything()],
        [batchBId, expect.anything()],
      ]);
      expect(inventory.findOrCreateRepackOutputBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId,
          itemId,
          batchNumber: 'RP-000001-L3',
          unitCost: '5.000000',
          quantity: '8.000000',
        }),
        expect.anything(),
      );
      expect(repository.saveLinePosting).toHaveBeenCalledWith(
        lineCId,
        destBatchId,
        '40.0000',
        expect.anything(),
      );
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId,
          quantity: '4.000000',
          movementType: 'REPACK_OUT',
          refId: orderId,
          sourceLineId: lineId,
        }),
        expect.anything(),
      );
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId,
          quantity: '2.000000',
          movementType: 'REPACK_WASTE',
          refId: orderId,
          sourceLineId: lineId,
        }),
        expect.anything(),
      );
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId: batchBId,
          quantity: '4.000000',
          movementType: 'REPACK_OUT',
          refId: orderId,
          sourceLineId: lineBId,
        }),
        expect.anything(),
      );
      expect(inventory.recordRepackInbound).toHaveBeenCalledWith(
        expect.objectContaining({
          destinationBatchId: destBatchId,
          quantity: '8.000000',
          unitCost: '5.000000',
          refId: orderId,
          sourceLineId: lineCId,
        }),
        expect.anything(),
      );
      expect(repository.markPosted).toHaveBeenCalledWith(orderId, expect.anything());
      expect(audit.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'REPACK_ORDER_POSTED',
          entityId: orderId,
        }),
        expect.anything(),
      );
      expect(result.order.status).toBe('POSTED');
    });

    it('capitalizes wastage cost and gives the rounding residual to the last output', async () => {
      const inputBatch = batch({
        id: batchId,
        unitCost: '3.333333',
        remainingQty: '3.000000',
      });
      const outputBatch = batch({ id: destBatchId, remainingQty: '0.000000' });
      repository.lockForUpdate.mockResolvedValue(
        orderRecord({ wastageTreatment: 'CAPITALIZE_TO_OUTPUT' }),
      );
      repository.listLines.mockResolvedValue([
        lineRecord({ id: lineId, batchId, baseQty: '3.000000', lineNo: 1 }),
        lineRecord({
          id: lineBId,
          direction: 'OUTPUT',
          batchId: null,
          baseQty: '1.000000',
          lineNo: 2,
        }),
        lineRecord({
          id: lineCId,
          direction: 'OUTPUT',
          batchId: null,
          baseQty: '1.000000',
          lineNo: 3,
        }),
      ]);
      inventory.lockBatch.mockImplementation((id: string) =>
        Promise.resolve(id === batchId ? inputBatch : outputBatch),
      );
      inventory.findOrCreateRepackOutputBatch.mockResolvedValue(outputBatch);
      repository.saveLinePosting.mockImplementation(
        (id: string, destinationBatchId: string, allocatedCost: string) =>
          Promise.resolve(
            lineRecord({ id, direction: 'OUTPUT', batchId: destinationBatchId, allocatedCost }),
          ),
      );

      await service.postOrder(orderId);

      expect(repository.saveLinePosting).toHaveBeenNthCalledWith(
        1,
        lineBId,
        destBatchId,
        '5.0000',
        expect.anything(),
      );
      expect(repository.saveLinePosting).toHaveBeenNthCalledWith(
        2,
        lineCId,
        destBatchId,
        '5.0000',
        expect.anything(),
      );
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({ movementType: 'REPACK_WASTE', quantity: '1.000000' }),
        expect.anything(),
      );
    });

    it('rejects cumulative shortage before creating outputs or movements', async () => {
      repository.listLines.mockResolvedValue([
        lineRecord({ id: lineId, batchId, baseQty: '60.000000', lineNo: 1 }),
        lineRecord({ id: lineBId, batchId, baseQty: '50.000000', lineNo: 2 }),
        lineRecord({
          id: lineCId,
          direction: 'OUTPUT',
          batchId: null,
          baseQty: '10.000000',
          lineNo: 3,
        }),
      ]);

      await expect(service.postOrder(orderId)).rejects.toThrow(InsufficientStockException);
      expect(inventory.findOrCreateRepackOutputBatch).not.toHaveBeenCalled();
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
      expect(inventory.recordRepackInbound).not.toHaveBeenCalled();
      expect(repository.markPosted).not.toHaveBeenCalled();
    });
  });

  describe('reverseOrder', () => {
    it('creates a linked reversal that restores original batches at original cost without waste', async () => {
      const originalInputBatch = batch({
        id: batchId,
        itemId,
        unitCost: '5.000000',
        remainingQty: '95.000000',
      });
      const originalOutputBatch = batch({
        id: batchBId,
        itemId: itemBId,
        unitCost: '5.000000',
        remainingQty: '4.000000',
      });
      const original = orderRecord({
        status: 'POSTED',
        postedAt: timestamp,
      });
      const originalLines = [
        lineRecord({
          id: lineId,
          direction: 'INPUT',
          itemId,
          batchId,
          baseQty: '5.000000',
          enteredQty: '5.000000',
          lineNo: 1,
        }),
        lineRecord({
          id: lineBId,
          direction: 'OUTPUT',
          itemId: itemBId,
          batchId: batchBId,
          baseQty: '4.000000',
          enteredQty: '4.000000',
          allocatedCost: '20.0000',
          lineNo: 2,
        }),
      ];
      repository.lockForUpdate.mockResolvedValue(original);
      repository.listLines.mockResolvedValueOnce(originalLines).mockResolvedValue([]);
      repository.insertOrder.mockResolvedValue(
        orderRecord({
          id: reversalId,
          docNo: 'RP-000002',
          reversesRepackOrderId: orderId,
          notes: 'Reversal of RP-000001',
        }),
      );
      let insertedCount = 0;
      repository.insertLine.mockImplementation(
        (input: {
          direction: 'INPUT' | 'OUTPUT';
          batchId: string | null;
          allocatedCost: string | null;
          baseQty: string;
        }) => {
          insertedCount += 1;
          return Promise.resolve(
            lineRecord({
              id: insertedCount === 1 ? reversalLineId : reversalLineBId,
              repackOrderId: reversalId,
              direction: input.direction,
              itemId: insertedCount === 1 ? itemId : itemBId,
              batchId: input.batchId,
              baseQty: input.baseQty,
              enteredQty: input.baseQty,
              allocatedCost: input.allocatedCost,
              lineNo: insertedCount,
            }),
          );
        },
      );
      inventory.lockBatch.mockImplementation((id: string) =>
        Promise.resolve(id === batchId ? originalInputBatch : originalOutputBatch),
      );
      repository.saveLinePosting.mockImplementation(
        (id: string, destinationBatchId: string, allocatedCost: string) =>
          Promise.resolve(
            lineRecord({
              id,
              repackOrderId: reversalId,
              direction: 'OUTPUT',
              itemId,
              batchId: destinationBatchId,
              allocatedCost,
              baseQty: '5.000000',
            }),
          ),
      );
      repository.markPosted.mockResolvedValue(
        orderRecord({
          id: reversalId,
          docNo: 'RP-000002',
          status: 'POSTED',
          postedAt: timestamp,
          reversesRepackOrderId: orderId,
        }),
      );

      const result = await service.reverseOrder(orderId, { createdBy: userId });

      expect(repository.findReversalId).toHaveBeenCalledWith(orderId, expect.anything());
      expect(repository.insertOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          reversesRepackOrderId: orderId,
          notes: 'Reversal of RP-000001',
          warehouseId,
          orderType: 'REPACK',
          wastageTreatment: 'EXPENSE',
        }),
        expect.anything(),
      );
      expect(repository.insertLine).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          direction: 'OUTPUT',
          batchId,
          baseQty: '5.000000',
          allocatedCost: '25.0000',
        }),
        expect.anything(),
      );
      expect(inventory.issueFromBatch).toHaveBeenCalledTimes(1);
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId: batchBId,
          quantity: '4.000000',
          movementType: 'REPACK_OUT',
          refId: reversalId,
          sourceLineId: reversalLineBId,
        }),
        expect.anything(),
      );
      expect(inventory.recordRepackInbound).toHaveBeenCalledTimes(1);
      expect(inventory.recordRepackInbound).toHaveBeenCalledWith(
        expect.objectContaining({
          destinationBatchId: batchId,
          quantity: '5.000000',
          unitCost: '5.000000',
          refId: reversalId,
          sourceLineId: reversalLineId,
        }),
        expect.anything(),
      );
      expect(inventory.recordRepackInbound).not.toHaveBeenCalledWith(
        expect.objectContaining({ unitCost: '6.250000' }),
        expect.anything(),
      );
      expect(inventory.findOrCreateRepackOutputBatch).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'REPACK_ORDER_REVERSED',
          entityId: reversalId,
        }),
        expect.anything(),
      );
      expect(result.order.reversesRepackOrderId).toBe(orderId);
    });

    it('rejects reversing drafts, reversals, or an already reversed order', async () => {
      repository.lockForUpdate.mockResolvedValue(orderRecord({ status: 'DRAFT' }));
      await expect(service.reverseOrder(orderId, {})).rejects.toThrow(DomainValidationException);

      repository.lockForUpdate.mockResolvedValue(
        orderRecord({ status: 'POSTED', postedAt: timestamp, reversesRepackOrderId: orderId }),
      );
      await expect(service.reverseOrder(orderId, {})).rejects.toThrow(DomainValidationException);

      repository.lockForUpdate.mockResolvedValue(
        orderRecord({ status: 'POSTED', postedAt: timestamp }),
      );
      repository.findReversalId.mockResolvedValue(reversalId);
      await expect(service.reverseOrder(orderId, {})).rejects.toThrow(DomainValidationException);
      expect(repository.insertOrder).not.toHaveBeenCalled();
    });
  });
});
