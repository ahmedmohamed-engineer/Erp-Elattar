import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { PoolClient } from 'pg';
import {
  DomainValidationException,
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
import { InventoryService } from '../../inventory/services/inventory.service';
import type { StockMovementRecord, WarehouseRecord } from '../../inventory/inventory.types';
import { PartiesService } from '../../parties/services/parties.service';
import type { PartyRecord } from '../../parties/parties.types';
import { SalesRepository } from '../repositories/sales.repository';
import type {
  SalesAllocationDetail,
  SalesInvoiceLineRecord,
  SalesInvoiceRecord,
  SalesReturnLineRecord,
  SalesReturnRecord,
} from '../sales.types';
import { SalesService } from './sales.service';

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

const customerId = '0b9c1e5a-1111-4111-8111-111111111111';
const warehouseId = '0b9c1e5a-2222-4222-8222-222222222222';
const itemId = '0b9c1e5a-3333-4333-8333-333333333333';
const uomId = '0b9c1e5a-4444-4444-8444-444444444444';
const invoiceId = '0b9c1e5a-5555-4555-8555-555555555555';
const lineId = '0b9c1e5a-6666-4666-8666-666666666666';
const allocationId = '0b9c1e5a-7777-4777-8777-777777777777';
const batchAId = '0b9c1e5a-8888-4888-8888-888888888888';
const batchBId = '0b9c1e5a-9999-4999-8999-999999999999';
const returnId = '0b9c1e5a-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const returnLineId = '0b9c1e5a-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userId = '0b9c1e5a-cccc-4ccc-8ccc-cccccccccccc';

const timestamp = new Date('2026-01-01T00:00:00.000Z');

const customer: PartyRecord = {
  id: customerId,
  code: 'CUS-1',
  type: 'CUSTOMER',
  name: 'عميل',
  phone: null,
  creditLimit: null,
  currentBalance: '0.0000',
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const warehouse: WarehouseRecord = {
  id: warehouseId,
  code: 'WH-1',
  nameAr: 'مخزن',
  nameEn: null,
  isActive: true,
  createdAt: timestamp,
  updatedAt: timestamp,
};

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

const invoice: SalesInvoiceRecord = {
  id: invoiceId,
  docNo: 'SI-000001',
  customerId,
  warehouseId,
  saleChannel: 'RETAIL',
  invoiceDate: '2026-01-01',
  status: 'DRAFT',
  totalAmount: '81.0000',
  paidAmount: '0.0000',
  totalCogs: '0.0000',
  createdBy: userId,
  postedAt: null,
  notes: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const postedInvoice: SalesInvoiceRecord = {
  ...invoice,
  status: 'POSTED',
  postedAt: timestamp,
};

const line: SalesInvoiceLineRecord = {
  id: lineId,
  salesInvoiceId: invoiceId,
  itemId,
  itemUomId: uomId,
  enteredQty: '2.000000',
  baseQty: '2000.000000',
  unitSellPrice: '10.5000',
  lineTotal: '21.0000',
  lineNo: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const allocationDetail: SalesAllocationDetail = {
  id: allocationId,
  salesInvoiceItemId: lineId,
  batchId: batchAId,
  deductedBaseQty: '2000.000000',
  unitCostPrice: '5.000000',
  lineCogs: '7500.0000',
  createdAt: timestamp,
  itemId,
  salesInvoiceId: invoiceId,
  salesInvoiceItemBaseQty: '2000.000000',
  salesInvoiceItemLineTotal: '21.0000',
};

const salesReturn: SalesReturnRecord = {
  id: returnId,
  docNo: 'SR-000001',
  salesInvoiceId: invoiceId,
  returnDate: '2026-01-02',
  status: 'DRAFT',
  totalAmount: '10.5000',
  createdBy: userId,
  postedAt: null,
  notes: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const returnLine: SalesReturnLineRecord = {
  id: returnLineId,
  salesReturnId: returnId,
  salesInvoiceItemBatchId: allocationId,
  baseQty: '1000.000000',
  lineTotal: '10.5000',
  lineNo: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const restockMovement: StockMovementRecord = {
  id: '3',
  warehouseId,
  itemId,
  batchId: batchAId,
  movementType: 'SALES_RETURN_IN',
  refType: 'SALES_RETURN',
  refId: returnId,
  qtyChange: '1000.000000',
  costSnapshot: '5.000000',
  balanceAfter: '1000.000000',
  createdBy: userId,
  sourceLineId: returnLineId,
  reversesMovementId: null,
  createdAt: timestamp,
};

function createRepositoryMock(): Mocked<SalesRepository> {
  return {
    insertInvoice: jest.fn(),
    findInvoiceById: jest.fn(),
    lockInvoiceForUpdate: jest.fn(),
    markInvoicePosted: jest.fn(),
    updateTotalCogs: jest.fn(),
    insertInvoiceLine: jest.fn(),
    listInvoiceLines: jest.fn(),
    insertItemBatch: jest.fn(),
    listItemBatchesByInvoice: jest.fn(),
    findItemBatchDetailById: jest.fn(),
    insertReturn: jest.fn(),
    findReturnById: jest.fn(),
    lockReturnForUpdate: jest.fn(),
    markReturnPosted: jest.fn(),
    insertReturnLine: jest.fn(),
    listReturnLines: jest.fn(),
    sumPostedReturnedBaseQty: jest.fn(),
    updatePaidAmount: jest.fn(),
    listInvoicePaidAmounts: jest.fn(),
    listInvoiceCogsReconciliation: jest.fn(),
    listPostedPartyBalanceImpacts: jest.fn(),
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

function createInventoryMock(): Mocked<InventoryService> {
  return {
    createWarehouse: jest.fn(),
    listWarehouses: jest.fn(),
    updateWarehouse: jest.fn(),
    getWarehouse: jest.fn(),
    getActiveWarehouse: jest.fn(),
    lockActiveWarehouse: jest.fn(),
    getBatch: jest.fn(),
    lockBatch: jest.fn(),
    findOrCreateTransferDestinationBatch: jest.fn(),
    recordTransferInbound: jest.fn(),
    findOrCreateRepackOutputBatch: jest.fn(),
    recordRepackInbound: jest.fn(),
    listBatches: jest.fn(),
    recordInbound: jest.fn(),
    recordSalesReturnInbound: jest.fn(),
    issueStockFefo: jest.fn(),
    issueFromBatch: jest.fn(),
    reverseMovement: jest.fn(),
    adjustStock: jest.fn(),
    reconcileBatches: jest.fn(),
    recordOpeningBalanceLine: jest.fn(),
    reverseOpeningBalanceMovement: jest.fn(),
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

describe('SalesService', () => {
  let service: SalesService;
  let repository: Mocked<SalesRepository>;
  let catalog: Mocked<CatalogService>;
  let inventory: Mocked<InventoryService>;
  let parties: Mocked<PartiesService>;
  let audit: Mocked<AuditService>;
  let transactionRunner: FakeTransactionRunner;

  beforeEach(async () => {
    repository = createRepositoryMock();
    catalog = createCatalogMock();
    inventory = createInventoryMock();
    parties = createPartiesMock();
    audit = { record: jest.fn() };
    transactionRunner = new FakeTransactionRunner();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SalesService,
        { provide: SalesRepository, useValue: repository },
        { provide: CatalogService, useValue: catalog },
        { provide: InventoryService, useValue: inventory },
        { provide: PartiesService, useValue: parties },
        { provide: AuditService, useValue: audit },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<SalesService>(SalesService);

    catalog.getItem.mockResolvedValue(item);
    catalog.getConversionFactor.mockResolvedValue('1000');
    inventory.getWarehouse.mockResolvedValue(warehouse);
    parties.findById.mockResolvedValue(customer);
    parties.lockForUpdate.mockResolvedValue(customer);
    parties.adjustBalance.mockResolvedValue(customer);
  });

  describe('createSalesInvoice', () => {
    it('computes line and invoice totals from base UoM quantities', async () => {
      repository.insertInvoice.mockResolvedValue(invoice);
      repository.insertInvoiceLine
        .mockResolvedValueOnce(line)
        .mockResolvedValueOnce({ ...line, id: returnLineId, lineNo: 2 });

      await service.createSalesInvoice({
        customerId,
        warehouseId,
        saleChannel: 'RETAIL',
        invoiceDate: '2026-01-01',
        createdBy: userId,
        lines: [
          { itemId, itemUomId: uomId, enteredQty: '2', unitSellPrice: '10.5' },
          { itemId, itemUomId: uomId, enteredQty: '3', unitSellPrice: '20' },
        ],
      });

      expect(repository.insertInvoice).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId,
          warehouseId,
          saleChannel: 'RETAIL',
          totalAmount: '81.0000',
        }),
        transactionRunner.client,
      );
      expect(repository.insertInvoiceLine).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          baseQty: '2000.000000',
          lineTotal: '21.0000',
          lineNo: 1,
        }),
        transactionRunner.client,
      );
      expect(repository.insertInvoiceLine).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          baseQty: '3000.000000',
          lineTotal: '60.0000',
          lineNo: 2,
        }),
        transactionRunner.client,
      );
    });

    it('rejects a party that is not a customer', async () => {
      parties.findById.mockResolvedValue({ ...customer, type: 'SUPPLIER' });

      await expect(
        service.createSalesInvoice({
          customerId,
          warehouseId,
          saleChannel: 'RETAIL',
          invoiceDate: '2026-01-01',
          createdBy: userId,
          lines: [{ itemId, itemUomId: uomId, enteredQty: '1', unitSellPrice: '1' }],
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertInvoice).not.toHaveBeenCalled();
    });
  });

  describe('postSalesInvoice', () => {
    beforeEach(() => {
      repository.lockInvoiceForUpdate.mockResolvedValue(invoice);
      repository.listInvoiceLines.mockResolvedValue([line]);
      inventory.issueStockFefo.mockResolvedValue({
        requestedQty: '2000.000000',
        allocatedQty: '2000.000000',
        allocations: [
          { batchId: batchAId, qty: '1500', unitCost: '5.000000', movementId: '1' },
          { batchId: batchBId, qty: '500', unitCost: '6.000000', movementId: '2' },
        ],
      });
      repository.insertItemBatch
        .mockResolvedValueOnce({
          id: '0b9c1e5a-eeee-4eee-8eee-eeeeeeeeeeee',
          salesInvoiceItemId: lineId,
          batchId: batchAId,
          deductedBaseQty: '1500.000000',
          unitCostPrice: '5.000000',
          lineCogs: '7500.0000',
          createdAt: timestamp,
        })
        .mockResolvedValueOnce({
          id: '0b9c1e5a-ffff-4fff-8fff-ffffffffffff',
          salesInvoiceItemId: lineId,
          batchId: batchBId,
          deductedBaseQty: '500.000000',
          unitCostPrice: '6.000000',
          lineCogs: '3000.0000',
          createdAt: timestamp,
        });
      repository.updateTotalCogs.mockResolvedValue({ ...invoice, totalCogs: '10500.0000' });
      repository.markInvoicePosted.mockResolvedValue(postedInvoice);
    });

    it('persists FEFO allocations, sums COGS, posts, and updates the customer receivable', async () => {
      await service.postSalesInvoice(invoiceId);

      const tx = transactionRunner.contexts[0];
      expect(inventory.issueStockFefo).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId,
          itemId,
          quantity: line.baseQty,
          movementType: 'SALES_OUT',
          refId: invoiceId,
          sourceLineId: lineId,
          createdBy: userId,
        }),
        tx,
      );
      expect(repository.insertItemBatch).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          salesInvoiceItemId: lineId,
          batchId: batchAId,
          deductedBaseQty: '1500.000000',
          unitCostPrice: '5.000000',
          lineCogs: '7500.0000',
        }),
        transactionRunner.client,
      );
      expect(repository.updateTotalCogs).toHaveBeenCalledWith(
        invoiceId,
        '10500.0000',
        transactionRunner.client,
      );
      expect(repository.markInvoicePosted).toHaveBeenCalledWith(
        invoiceId,
        transactionRunner.client,
      );
      expect(parties.adjustBalance).toHaveBeenCalledWith(
        customerId,
        '81.0000',
        transactionRunner.client,
      );
    });

    it('propagates InsufficientStockException so the transaction rolls back', async () => {
      inventory.issueStockFefo.mockRejectedValue(
        new InsufficientStockException('100.000000', '2000.000000'),
      );

      await expect(service.postSalesInvoice(invoiceId)).rejects.toBeInstanceOf(
        InsufficientStockException,
      );
      expect(repository.insertItemBatch).not.toHaveBeenCalled();
      expect(repository.markInvoicePosted).not.toHaveBeenCalled();
      expect(parties.adjustBalance).not.toHaveBeenCalled();
    });

    it('rejects posting an invoice that is not DRAFT', async () => {
      repository.lockInvoiceForUpdate.mockResolvedValue(postedInvoice);

      await expect(service.postSalesInvoice(invoiceId)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(inventory.issueStockFefo).not.toHaveBeenCalled();
    });

    it('reuses an externally provided TransactionContext', async () => {
      const externalClient = { query: jest.fn() } as unknown as PoolClient;
      const externalContext: TransactionContext = { id: 'external-tx', client: externalClient };

      await service.postSalesInvoice(invoiceId, externalContext);

      expect(transactionRunner.contexts).toHaveLength(0);
      expect(repository.lockInvoiceForUpdate).toHaveBeenCalledWith(invoiceId, externalClient);
      expect(inventory.issueStockFefo).toHaveBeenCalledWith(expect.anything(), externalContext);
    });
  });

  describe('createSalesReturn', () => {
    beforeEach(() => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('0');
    });

    it('rejects an allocation that belongs to another invoice', async () => {
      repository.findInvoiceById.mockResolvedValue(postedInvoice);
      repository.findItemBatchDetailById.mockResolvedValue({
        ...allocationDetail,
        salesInvoiceId: returnId,
      });

      await expect(
        service.createSalesReturn({
          salesInvoiceId: invoiceId,
          createdBy: userId,
          lines: [{ salesInvoiceItemBatchId: allocationId, baseQty: '10' }],
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertReturn).not.toHaveBeenCalled();
    });

    it('values return lines at the original sale value', async () => {
      repository.findInvoiceById.mockResolvedValue(postedInvoice);
      repository.findItemBatchDetailById.mockResolvedValue(allocationDetail);
      repository.insertReturn.mockResolvedValue(salesReturn);
      repository.insertReturnLine.mockResolvedValue(returnLine);

      await service.createSalesReturn({
        salesInvoiceId: invoiceId,
        createdBy: userId,
        lines: [{ salesInvoiceItemBatchId: allocationId, baseQty: '1000' }],
      });

      expect(repository.insertReturn).toHaveBeenCalledWith(
        expect.objectContaining({ totalAmount: '10.5000', salesInvoiceId: invoiceId }),
        transactionRunner.client,
      );
      expect(repository.insertReturnLine).toHaveBeenCalledWith(
        expect.objectContaining({
          baseQty: '1000.000000',
          lineTotal: '10.5000',
          lineNo: 1,
        }),
        transactionRunner.client,
      );
    });

    it('rejects cumulative payload quantities across duplicate allocation lines', async () => {
      repository.findInvoiceById.mockResolvedValue(postedInvoice);
      repository.findItemBatchDetailById.mockResolvedValue(allocationDetail);

      await expect(
        service.createSalesReturn({
          salesInvoiceId: invoiceId,
          createdBy: userId,
          lines: [
            { salesInvoiceItemBatchId: allocationId, baseQty: '1200' },
            { salesInvoiceItemBatchId: allocationId, baseQty: '1200' },
          ],
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.sumPostedReturnedBaseQty).toHaveBeenCalledTimes(1);
      expect(repository.sumPostedReturnedBaseQty).toHaveBeenCalledWith(
        allocationId,
        transactionRunner.client,
      );
      expect(repository.insertReturn).not.toHaveBeenCalled();
    });
  });

  describe('postSalesReturn', () => {
    beforeEach(() => {
      repository.lockReturnForUpdate.mockResolvedValue(salesReturn);
      repository.lockInvoiceForUpdate.mockResolvedValue(postedInvoice);
      repository.listReturnLines.mockResolvedValue([returnLine]);
      repository.findItemBatchDetailById.mockResolvedValue(allocationDetail);
      inventory.recordSalesReturnInbound.mockResolvedValue(restockMovement);
      repository.markReturnPosted.mockResolvedValue({
        ...salesReturn,
        status: 'POSTED',
        postedAt: timestamp,
      });
    });

    it('rejects cumulative returns beyond the sold allocation', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('1005.000000');

      await expect(service.postSalesReturn(returnId)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(inventory.recordSalesReturnInbound).not.toHaveBeenCalled();
      expect(repository.markReturnPosted).not.toHaveBeenCalled();
    });

    it('restocks the original batch at its cost and reduces the customer receivable by sale value', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('0');

      await service.postSalesReturn(returnId);

      const tx = transactionRunner.contexts[0];
      expect(inventory.recordSalesReturnInbound).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId,
          itemId: allocationDetail.itemId,
          originalBatchId: allocationDetail.batchId,
          quantity: returnLine.baseQty,
          unitCost: allocationDetail.unitCostPrice,
          fallbackBatchNumber: 'SR-000001-L1',
          refId: returnId,
          sourceLineId: returnLineId,
          createdBy: userId,
        }),
        tx,
      );
      expect(repository.markReturnPosted).toHaveBeenCalledWith(returnId, transactionRunner.client);
      expect(parties.adjustBalance).toHaveBeenCalledWith(
        customerId,
        '-10.5',
        transactionRunner.client,
      );
    });

    it('rejects cumulative quantities across multiple lines in the posted return payload', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('0');
      repository.listReturnLines.mockResolvedValue([
        {
          ...returnLine,
          id: '0b9c1e5a-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
          baseQty: '1100.000000',
          lineNo: 1,
        },
        {
          ...returnLine,
          id: '0b9c1e5a-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
          baseQty: '1000.000000',
          lineNo: 2,
        },
      ]);

      await expect(service.postSalesReturn(returnId)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.sumPostedReturnedBaseQty).toHaveBeenCalledWith(
        allocationId,
        transactionRunner.client,
      );
      expect(inventory.recordSalesReturnInbound).not.toHaveBeenCalled();
      expect(repository.markReturnPosted).not.toHaveBeenCalled();
    });

    it('propagates restock failures so the return rolls back', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('0');
      inventory.recordSalesReturnInbound.mockRejectedValue(
        new InsufficientStockException('0.000000', '1000.000000'),
      );

      await expect(service.postSalesReturn(returnId)).rejects.toBeInstanceOf(
        InsufficientStockException,
      );
      expect(repository.markReturnPosted).not.toHaveBeenCalled();
      expect(parties.adjustBalance).not.toHaveBeenCalled();
    });
  });

  describe('applyPaymentAllocation', () => {
    it('adds the allocation to paid_amount with DecimalMath', async () => {
      repository.lockInvoiceForUpdate.mockResolvedValue({ ...invoice, paidAmount: '10.0000' });
      repository.updatePaidAmount.mockResolvedValue({ ...invoice, paidAmount: '20.5000' });

      const result = await service.applyPaymentAllocation(invoiceId, '10.5');

      expect(repository.updatePaidAmount).toHaveBeenCalledWith(
        invoiceId,
        '20.5000',
        transactionRunner.client,
      );
      expect(result.paidAmount).toBe('20.5000');
    });

    it('rejects an allocation that would exceed the invoice total', async () => {
      repository.lockInvoiceForUpdate.mockResolvedValue({ ...invoice, paidAmount: '80.0000' });

      await expect(service.applyPaymentAllocation(invoiceId, '10')).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.updatePaidAmount).not.toHaveBeenCalled();
    });

    it('throws EntityNotFoundException for an unknown invoice', async () => {
      repository.lockInvoiceForUpdate.mockResolvedValue(null);

      await expect(service.applyPaymentAllocation(invoiceId, '10')).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });
  });
});
