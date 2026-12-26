import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  EntityNotFoundException,
  InsufficientStockException,
} from '../../../common/exceptions/domain-exceptions';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionOptions,
  type TransactionRunner,
} from '../../../common/transactions/transaction-runner';
import { AuditService } from '../../audit/services/audit.service';
import { CatalogService } from '../../catalog/services/catalog.service';
import type {
  InventoryBatchRecord,
  StockMovementRecord,
  WarehouseRecord,
} from '../inventory.types';
import { InventoryRepository } from '../repositories/inventory.repository';
import { InventoryService } from './inventory.service';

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

type CatalogItem = Awaited<ReturnType<CatalogService['getItem']>>;

const warehouseId = '0b9c1e5a-1111-4111-8111-111111111111';
const itemId = '0b9c1e5a-2222-4222-8222-222222222222';
const kgUomId = '0b9c1e5a-3333-4333-8333-333333333333';
const userId = '0b9c1e5a-4444-4444-8444-444444444444';
const invoiceId = '0b9c1e5a-5555-4555-8555-555555555555';
const batchAId = '0b9c1e5a-6666-4666-8666-666666666666';
const batchBId = '0b9c1e5a-7777-4777-8777-777777777777';

const timestamp = new Date('2026-01-01T00:00:00.000Z');

const warehouse: WarehouseRecord = {
  id: warehouseId,
  code: 'WH-1',
  nameAr: 'المخزن الرئيسي',
  nameEn: 'Main warehouse',
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const item: CatalogItem = {
  id: itemId,
  categoryId: '0b9c1e5a-8888-4888-8888-888888888888',
  baseUomId: kgUomId,
  sku: 'SKU-1',
  nameAr: 'صنف',
  nameEn: null,
  itemType: 'STOCKED',
  minStockAlert: null,
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const serviceItem: CatalogItem = { ...item, itemType: 'SERVICE' };

const batchA: InventoryBatchRecord = {
  id: batchAId,
  warehouseId,
  itemId,
  batchNumber: 'LOT-A',
  unitCost: '5.000000',
  initialQty: '100.000000',
  remainingQty: '100.000000',
  productionDate: null,
  expiryDate: '2026-03-01',
  status: 'ACTIVE',
  receivedAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const batchB: InventoryBatchRecord = {
  ...batchA,
  id: batchBId,
  batchNumber: 'LOT-B',
  remainingQty: '80.000000',
  expiryDate: '2026-06-01',
};

function stockMovement(overrides: Partial<StockMovementRecord> = {}): StockMovementRecord {
  return {
    id: '1',
    warehouseId,
    itemId,
    batchId: batchAId,
    movementType: 'SALES_OUT',
    refType: 'SALES_INVOICE',
    refId: invoiceId,
    qtyChange: '-100.000000',
    costSnapshot: '5.000000',
    balanceAfter: '0.000000',
    createdBy: userId,
    sourceLineId: null,
    reversesMovementId: null,
    createdAt: timestamp,
    ...overrides,
  };
}

function createRepositoryMock(): Mocked<InventoryRepository> {
  return {
    findWarehouseById: jest.fn(),
    lockWarehouseForUpdate: jest.fn(),
    listWarehouses: jest.fn(),
    findWarehouseConflict: jest.fn(),
    insertWarehouse: jest.fn(),
    updateWarehouse: jest.fn(),
    findBatchById: jest.fn(),
    listBatches: jest.fn(),
    lockEligibleBatchesForUpdate: jest.fn(),
    lockBatchForUpdate: jest.fn(),
    findReusableDestinationBatchForUpdate: jest.fn(),
    insertBatch: jest.fn(),
    insertStockMovement: jest.fn(),
    findMovementById: jest.fn(),
    findReversalMovementId: jest.fn(),
    listBatchReconciliation: jest.fn(),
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

describe('InventoryService', () => {
  let service: InventoryService;
  let repository: Mocked<InventoryRepository>;
  let catalog: Mocked<CatalogService>;
  let audit: Mocked<AuditService>;
  let transactionRunner: FakeTransactionRunner;

  beforeEach(async () => {
    repository = createRepositoryMock();
    catalog = createCatalogMock();
    audit = { record: jest.fn() };
    transactionRunner = new FakeTransactionRunner();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryService,
        { provide: InventoryRepository, useValue: repository },
        { provide: CatalogService, useValue: catalog },
        { provide: AuditService, useValue: audit },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<InventoryService>(InventoryService);

    catalog.getItem.mockResolvedValue(item);
    catalog.getConversionFactorByUom.mockResolvedValue('1');
    repository.findWarehouseById.mockResolvedValue(warehouse);
  });

  describe('warehouses', () => {
    it('normalizes the code and inserts inside a transaction', async () => {
      repository.findWarehouseConflict.mockResolvedValue(null);
      repository.insertWarehouse.mockResolvedValue(warehouse);

      const result = await service.createWarehouse({ code: ' wh-1 ', nameAr: ' Main ' });

      expect(repository.findWarehouseConflict).toHaveBeenCalledWith(
        { code: 'WH-1', nameAr: 'Main', nameEn: null },
        transactionRunner.client,
      );
      expect(repository.insertWarehouse).toHaveBeenCalledWith(
        { code: 'WH-1', nameAr: 'Main', nameEn: null },
        transactionRunner.client,
      );
      expect(result).toBe(warehouse);
    });

    it('rejects duplicate code or name before inserting', async () => {
      repository.findWarehouseConflict.mockResolvedValue({ field: 'nameAr', value: 'Main' });

      await expect(
        service.createWarehouse({ code: 'WH-2', nameAr: 'Main' }),
      ).rejects.toBeInstanceOf(DuplicateResourceException);
      expect(repository.insertWarehouse).not.toHaveBeenCalled();
    });

    it('lists with filters and pagination', async () => {
      repository.listWarehouses.mockResolvedValue({ items: [warehouse], total: 1 });

      const result = await service.listWarehouses({
        code: ' wh-1 ',
        isActive: true,
        search: ' main ',
        limit: 10,
        offset: 20,
      });

      expect(repository.listWarehouses).toHaveBeenCalledWith({
        code: 'WH-1',
        isActive: true,
        search: 'main',
        limit: 10,
        offset: 20,
      });
      expect(result).toEqual({ items: [warehouse], total: 1, page: 3, pageSize: 10 });
    });

    it('rejects an out-of-range page size', async () => {
      await expect(service.listWarehouses({ limit: 101 })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.listWarehouses).not.toHaveBeenCalled();
    });

    it('throws EntityNotFoundException for an unknown warehouse', async () => {
      repository.findWarehouseById.mockResolvedValue(null);

      await expect(service.getWarehouse(warehouseId)).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });

    it('updates metadata and soft-deactivates without touching stock or ledger fields', async () => {
      repository.lockWarehouseForUpdate.mockResolvedValue(warehouse);
      repository.findWarehouseConflict.mockResolvedValue(null);
      repository.updateWarehouse.mockResolvedValue({
        ...warehouse,
        code: 'WH-2',
        nameAr: 'Updated',
        nameEn: null,
        isActive: false,
      });

      const result = await service.updateWarehouse(warehouseId, {
        code: ' wh-2 ',
        nameAr: ' Updated ',
        nameEn: null,
        isActive: false,
      });

      expect(repository.findWarehouseConflict).toHaveBeenCalledWith(
        { code: 'WH-2', nameAr: 'Updated', nameEn: null, excludeId: warehouseId },
        transactionRunner.client,
      );
      expect(repository.updateWarehouse).toHaveBeenCalledWith(
        warehouseId,
        { code: 'WH-2', nameAr: 'Updated', nameEn: null, isActive: false },
        transactionRunner.client,
      );
      expect(result.isActive).toBe(false);
      expect(result).not.toHaveProperty('remainingQty');
    });

    it('rejects an empty update, duplicate update, and unknown warehouse', async () => {
      repository.lockWarehouseForUpdate.mockResolvedValue(warehouse);

      await expect(service.updateWarehouse(warehouseId, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );

      repository.findWarehouseConflict.mockResolvedValue({ field: 'code', value: 'WH-2' });
      await expect(service.updateWarehouse(warehouseId, { code: 'wh-2' })).rejects.toBeInstanceOf(
        DuplicateResourceException,
      );
      expect(repository.updateWarehouse).not.toHaveBeenCalled();

      repository.lockWarehouseForUpdate.mockResolvedValue(null);
      await expect(service.updateWarehouse(warehouseId, { isActive: true })).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });

  describe('recordInbound', () => {
    const dto = {
      warehouseId,
      itemId,
      quantity: '2',
      uomId: kgUomId,
      unitCost: '5',
      batchNumber: 'LOT-A',
      movementType: 'PURCHASE_IN' as const,
      refId: invoiceId,
      createdBy: userId,
    };

    beforeEach(() => {
      catalog.getConversionFactorByUom.mockResolvedValue('1000');
      repository.insertBatch.mockResolvedValue(batchA);
      repository.insertStockMovement.mockResolvedValue(
        stockMovement({
          movementType: 'PURCHASE_IN',
          qtyChange: '2000.000000',
          refType: 'PURCHASE_INVOICE',
        }),
      );
    });

    it('converts to base UoM, creates a zero-balance layer and the ledger row', async () => {
      await service.recordInbound(dto);

      expect(transactionRunner.contexts).toHaveLength(1);
      expect(catalog.getConversionFactorByUom).toHaveBeenCalledWith(
        itemId,
        kgUomId,
        transactionRunner.client,
      );
      expect(repository.insertBatch).toHaveBeenCalledWith(
        {
          warehouseId,
          itemId,
          batchNumber: 'LOT-A',
          unitCost: '5.000000',
          initialQty: '2000.000000',
          remainingQty: '0.000000',
          productionDate: null,
          expiryDate: null,
        },
        transactionRunner.client,
      );
      expect(repository.insertStockMovement).toHaveBeenCalledWith(
        {
          warehouseId,
          itemId,
          batchId: batchAId,
          movementType: 'PURCHASE_IN',
          refType: 'PURCHASE_INVOICE',
          refId: invoiceId,
          qtyChange: '2000.000000',
          costSnapshot: '5.000000',
          balanceAfter: '2000.000000',
          createdBy: userId,
          sourceLineId: null,
          reversesMovementId: null,
        },
        transactionRunner.client,
      );
    });

    it('rejects non-stocked items before writing anything', async () => {
      catalog.getItem.mockResolvedValue(serviceItem);

      await expect(service.recordInbound(dto)).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertBatch).not.toHaveBeenCalled();
    });

    it('rejects the removed OPENING_BALANCE movement type', async () => {
      await expect(
        service.recordInbound({ ...dto, movementType: 'OPENING_BALANCE' } as never),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertBatch).not.toHaveBeenCalled();
    });

    it('rejects a document-bound movement without a reference', async () => {
      await expect(
        service.recordInbound({ ...dto, refId: undefined } as never),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertBatch).not.toHaveBeenCalled();
    });

    it('propagates repository failures so the transaction rolls back', async () => {
      repository.insertStockMovement.mockRejectedValue(
        new DuplicateResourceException('Stock movement', 'uq_stock_movements_source_line', 'dup'),
      );

      await expect(service.recordInbound(dto)).rejects.toBeInstanceOf(DuplicateResourceException);
    });

    it('reuses an externally provided TransactionContext instead of opening one', async () => {
      const externalClient = { query: jest.fn() } as unknown as PoolClient;
      const externalContext: TransactionContext = { id: 'external-tx', client: externalClient };

      await service.recordInbound(dto, externalContext);

      expect(transactionRunner.contexts).toHaveLength(0);
      expect(repository.insertBatch).toHaveBeenCalledWith(expect.anything(), externalClient);
    });
  });

  describe('recordSalesReturnInbound', () => {
    const dto = {
      warehouseId,
      itemId,
      originalBatchId: batchAId,
      quantity: '5',
      unitCost: '5',
      fallbackBatchNumber: 'SR-1-L1',
      refId: invoiceId,
      sourceLineId: '0b9c1e5a-8888-4888-8888-888888888888',
      createdBy: userId,
    };

    function returnMovement(batchId: string, overrides: Partial<StockMovementRecord> = {}) {
      return stockMovement({
        id: '31',
        batchId,
        movementType: 'SALES_RETURN_IN',
        refType: 'SALES_RETURN',
        refId: invoiceId,
        qtyChange: '5.000000',
        costSnapshot: '5.000000',
        balanceAfter: '5.000000',
        sourceLineId: dto.sourceLineId,
        ...overrides,
      });
    }

    it('restores an active, unexpired original batch without creating a new batch', async () => {
      repository.lockBatchForUpdate.mockResolvedValue({ ...batchA, expiryDate: null });
      repository.insertStockMovement.mockResolvedValue(returnMovement(batchAId));

      await service.recordSalesReturnInbound(dto);

      expect(repository.lockBatchForUpdate).toHaveBeenCalledWith(
        batchAId,
        transactionRunner.client,
      );
      expect(repository.insertBatch).not.toHaveBeenCalled();
      expect(repository.insertStockMovement).toHaveBeenCalledWith(
        {
          warehouseId,
          itemId,
          batchId: batchAId,
          movementType: 'SALES_RETURN_IN',
          refType: 'SALES_RETURN',
          refId: invoiceId,
          qtyChange: '5.000000',
          costSnapshot: '5.000000',
          balanceAfter: '5.000000',
          createdBy: userId,
          sourceLineId: dto.sourceLineId,
          reversesMovementId: null,
        },
        transactionRunner.client,
      );
    });

    it.each(['QUARANTINED', 'DEPLETED', 'DISPOSED'] as const)(
      'falls back to a new batch when the original is %s',
      async (status) => {
        repository.lockBatchForUpdate.mockResolvedValue({ ...batchA, status });
        repository.insertBatch.mockResolvedValue({
          ...batchA,
          id: batchBId,
          batchNumber: dto.fallbackBatchNumber,
          initialQty: '5.000000',
          remainingQty: '5.000000',
          productionDate: null,
          expiryDate: null,
        });
        repository.insertStockMovement.mockResolvedValue(returnMovement(batchBId));

        await service.recordSalesReturnInbound(dto);

        expect(repository.insertBatch).toHaveBeenCalledWith(
          {
            warehouseId,
            itemId,
            batchNumber: dto.fallbackBatchNumber,
            unitCost: '5.000000',
            initialQty: '5.000000',
            remainingQty: '0.000000',
            productionDate: null,
            expiryDate: null,
          },
          transactionRunner.client,
        );
        expect(repository.insertStockMovement).toHaveBeenCalledWith(
          expect.objectContaining({ batchId: batchBId, costSnapshot: '5.000000' }),
          transactionRunner.client,
        );
      },
    );

    it('falls back to a new batch when the original batch is expired or missing', async () => {
      repository.lockBatchForUpdate
        .mockResolvedValueOnce({ ...batchA, expiryDate: '2000-01-01' })
        .mockResolvedValueOnce(null);
      repository.insertBatch.mockResolvedValue({
        ...batchA,
        id: batchBId,
        batchNumber: dto.fallbackBatchNumber,
        initialQty: '5.000000',
        remainingQty: '5.000000',
        productionDate: null,
        expiryDate: null,
      });
      repository.insertStockMovement.mockResolvedValue(returnMovement(batchBId));

      await service.recordSalesReturnInbound(dto);
      await service.recordSalesReturnInbound(dto);

      expect(repository.insertBatch).toHaveBeenCalledTimes(2);
    });

    it('rejects an original batch that belongs to another warehouse or item', async () => {
      repository.lockBatchForUpdate.mockResolvedValue({ ...batchA, warehouseId: batchBId });

      await expect(service.recordSalesReturnInbound(dto)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertBatch).not.toHaveBeenCalled();
      expect(repository.insertStockMovement).not.toHaveBeenCalled();
    });
  });

  describe('issueStockFefo', () => {
    const dto = {
      warehouseId,
      itemId,
      quantity: '150',
      movementType: 'SALES_OUT' as const,
      refId: invoiceId,
      createdBy: userId,
    };

    it('allocates across FEFO layers in deterministic order', async () => {
      repository.lockEligibleBatchesForUpdate.mockResolvedValue([batchA, batchB]);
      repository.insertStockMovement
        .mockResolvedValueOnce(
          stockMovement({ id: '11', qtyChange: '-100.000000', balanceAfter: '0.000000' }),
        )
        .mockResolvedValueOnce(
          stockMovement({
            id: '12',
            batchId: batchBId,
            qtyChange: '-50.000000',
            balanceAfter: '30.000000',
          }),
        );

      const result = await service.issueStockFefo(dto);

      expect(repository.lockEligibleBatchesForUpdate).toHaveBeenCalledWith(
        warehouseId,
        itemId,
        transactionRunner.client,
      );
      expect(repository.insertStockMovement).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          batchId: batchAId,
          qtyChange: '-100.000000',
          refType: 'SALES_INVOICE',
        }),
        transactionRunner.client,
      );
      expect(repository.insertStockMovement).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ batchId: batchBId, qtyChange: '-50.000000' }),
        transactionRunner.client,
      );
      expect(result.allocations).toEqual([
        { batchId: batchAId, qty: '100', unitCost: '5.000000', movementId: '11' },
        { batchId: batchBId, qty: '50', unitCost: '5.000000', movementId: '12' },
      ]);
    });

    it('throws InsufficientStockException and lets the transaction roll back when demand cannot be met', async () => {
      repository.lockEligibleBatchesForUpdate.mockResolvedValue([batchA, batchB]);
      repository.insertStockMovement
        .mockResolvedValueOnce(stockMovement({ id: '11' }))
        .mockResolvedValueOnce(stockMovement({ id: '12', batchId: batchBId }));

      await expect(service.issueStockFefo({ ...dto, quantity: '200' })).rejects.toBeInstanceOf(
        InsufficientStockException,
      );
    });

    it('converts an entered UoM quantity before allocating', async () => {
      catalog.getConversionFactorByUom.mockResolvedValue('1000');
      repository.lockEligibleBatchesForUpdate.mockResolvedValue([batchA]);
      repository.insertStockMovement.mockResolvedValue(stockMovement({ id: '11' }));

      await service.issueStockFefo({ ...dto, quantity: '0.1', uomId: kgUomId });

      expect(repository.insertStockMovement).toHaveBeenCalledWith(
        expect.objectContaining({ qtyChange: '-100.000000' }),
        transactionRunner.client,
      );
    });
  });

  describe('issueFromBatch', () => {
    const dto = {
      warehouseId,
      itemId,
      batchId: batchAId,
      quantity: '0.05',
      uomId: kgUomId,
      movementType: 'PURCHASE_RETURN_OUT' as const,
      refId: invoiceId,
      createdBy: userId,
    };

    it('locks the batch, converts the UoM, and appends a negative ledger row', async () => {
      catalog.getConversionFactorByUom.mockResolvedValue('1000');
      repository.lockBatchForUpdate.mockResolvedValue(batchA);
      repository.insertStockMovement.mockResolvedValue(
        stockMovement({
          movementType: 'PURCHASE_RETURN_OUT',
          refType: 'PURCHASE_RETURN',
          qtyChange: '-50.000000',
          balanceAfter: '50.000000',
        }),
      );

      await service.issueFromBatch(dto);

      expect(repository.lockBatchForUpdate).toHaveBeenCalledWith(
        batchAId,
        transactionRunner.client,
      );
      expect(repository.insertStockMovement).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId: batchAId,
          movementType: 'PURCHASE_RETURN_OUT',
          refType: 'PURCHASE_RETURN',
          qtyChange: '-50.000000',
          costSnapshot: '5.000000',
          balanceAfter: '50.000000',
        }),
        transactionRunner.client,
      );
    });

    it('throws InsufficientStockException when the batch cannot cover the request', async () => {
      repository.lockBatchForUpdate.mockResolvedValue(batchA);

      await expect(service.issueFromBatch({ ...dto, quantity: '150' })).rejects.toBeInstanceOf(
        InsufficientStockException,
      );
      expect(repository.insertStockMovement).not.toHaveBeenCalled();
    });

    it('rejects a batch that belongs to another warehouse or item', async () => {
      repository.lockBatchForUpdate.mockResolvedValue({
        ...batchA,
        warehouseId: batchBId,
      });

      await expect(service.issueFromBatch(dto)).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertStockMovement).not.toHaveBeenCalled();
    });
  });

  describe('reverseMovement', () => {
    const adjustmentMovement = stockMovement({
      movementType: 'ADJUSTMENT_IN',
      refType: 'STOCK_ADJUSTMENT',
      qtyChange: '100.000000',
      balanceAfter: '100.000000',
    });

    it('appends an opposite-sign REVERSAL_OUT movement on the same batch', async () => {
      repository.findMovementById.mockResolvedValue(adjustmentMovement);
      repository.findReversalMovementId.mockResolvedValue(null);
      repository.insertStockMovement.mockResolvedValue(
        stockMovement({
          id: '20',
          movementType: 'REVERSAL_OUT',
          refType: 'STOCK_ADJUSTMENT',
          qtyChange: '-100.000000',
          reversesMovementId: '1',
        }),
      );

      await service.reverseMovement('1', { createdBy: userId });

      expect(repository.insertStockMovement).toHaveBeenCalledWith(
        expect.objectContaining({
          batchId: batchAId,
          movementType: 'REVERSAL_OUT',
          qtyChange: '-100.000000',
          reversesMovementId: '1',
          refType: 'STOCK_ADJUSTMENT',
          refId: invoiceId,
        }),
        transactionRunner.client,
      );
    });

    it('rejects reversing a movement twice', async () => {
      repository.findMovementById.mockResolvedValue(adjustmentMovement);
      repository.findReversalMovementId.mockResolvedValue('21');

      await expect(service.reverseMovement('1', { createdBy: userId })).rejects.toBeInstanceOf(
        DuplicateResourceException,
      );
      expect(repository.insertStockMovement).not.toHaveBeenCalled();
    });

    it.each([
      'OPENING_BALANCE',
      'SALES_OUT',
      'PURCHASE_IN',
      'SALES_RETURN_IN',
      'TRANSFER_OUT',
    ] as const)('rejects directly reversing document-linked %s movements', async (movementType) => {
      repository.findMovementById.mockResolvedValue(stockMovement({ movementType }));

      await expect(service.reverseMovement('1', { createdBy: userId })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.findReversalMovementId).not.toHaveBeenCalled();
      expect(repository.insertStockMovement).not.toHaveBeenCalled();
    });

    it('rejects reversing a reversal movement', async () => {
      repository.findMovementById.mockResolvedValue(
        stockMovement({ movementType: 'REVERSAL_IN', qtyChange: '100.000000' }),
      );

      await expect(service.reverseMovement('1', { createdBy: userId })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
    });

    it('throws EntityNotFoundException for an unknown movement', async () => {
      repository.findMovementById.mockResolvedValue(null);

      await expect(service.reverseMovement('999', { createdBy: userId })).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });
});
