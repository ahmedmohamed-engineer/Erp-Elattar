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
import { ProcurementRepository } from '../repositories/procurement.repository';
import type {
  PurchaseInvoiceLineRecord,
  PurchaseInvoiceRecord,
  PurchaseReturnLineRecord,
  PurchaseReturnRecord,
} from '../procurement.types';
import { ProcurementService } from './procurement.service';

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

const supplierId = '0b9c1e5a-1111-4111-8111-111111111111';
const warehouseId = '0b9c1e5a-2222-4222-8222-222222222222';
const itemId = '0b9c1e5a-3333-4333-8333-333333333333';
const uomId = '0b9c1e5a-4444-4444-8444-444444444444';
const invoiceId = '0b9c1e5a-5555-4555-8555-555555555555';
const lineId = '0b9c1e5a-6666-4666-8666-666666666666';
const lineTwoId = '0b9c1e5a-7777-4777-8777-777777777777';
const batchId = '0b9c1e5a-8888-4888-8888-888888888888';
const returnId = '0b9c1e5a-9999-4999-8999-999999999999';
const returnLineId = '0b9c1e5a-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userId = '0b9c1e5a-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const timestamp = new Date('2026-01-01T00:00:00.000Z');

const supplier: PartyRecord = {
  id: supplierId,
  code: 'SUP-1',
  type: 'SUPPLIER',
  name: 'مورد',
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
  categoryId: '0b9c1e5a-cccc-4ccc-8ccc-cccccccccccc',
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

const invoice: PurchaseInvoiceRecord = {
  id: invoiceId,
  docNo: 'PI-000001',
  supplierId,
  warehouseId,
  invoiceDate: '2026-01-01',
  status: 'DRAFT',
  totalAmount: '86.0000',
  paidAmount: '0.0000',
  landedCostExtra: '0.0000',
  landedCostMethod: 'NONE',
  createdBy: userId,
  postedAt: null,
  notes: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const invoiceLine: PurchaseInvoiceLineRecord = {
  id: lineId,
  purchaseInvoiceId: invoiceId,
  itemId,
  itemUomId: uomId,
  batchId: null,
  enteredQty: '2.000000',
  baseQty: '2000.000000',
  unitPrice: '10.5000',
  allocatedLandedCost: '0.0000',
  effectiveBaseCost: '0.011148',
  lineNo: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const postedInvoice: PurchaseInvoiceRecord = {
  ...invoice,
  status: 'POSTED',
  postedAt: timestamp,
};

const purchaseReturn: PurchaseReturnRecord = {
  id: returnId,
  docNo: 'PR-000001',
  purchaseInvoiceId: invoiceId,
  returnDate: '2026-01-02',
  status: 'DRAFT',
  totalAmount: '50.0000',
  createdBy: userId,
  postedAt: null,
  notes: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const returnLine: PurchaseReturnLineRecord = {
  id: returnLineId,
  purchaseReturnId: returnId,
  purchaseInvoiceItemId: lineId,
  batchId,
  baseQty: '500.000000',
  lineTotal: '50.0000',
  lineNo: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const movement: StockMovementRecord = {
  id: '1',
  warehouseId,
  itemId,
  batchId,
  movementType: 'PURCHASE_IN',
  refType: 'PURCHASE_INVOICE',
  refId: invoiceId,
  qtyChange: '2000.000000',
  costSnapshot: '0.011148',
  balanceAfter: '2000.000000',
  createdBy: userId,
  sourceLineId: lineId,
  reversesMovementId: null,
  createdAt: timestamp,
};

function createRepositoryMock(): Mocked<ProcurementRepository> {
  return {
    insertInvoice: jest.fn(),
    findInvoiceById: jest.fn(),
    lockInvoiceForUpdate: jest.fn(),
    markInvoicePosted: jest.fn(),
    insertInvoiceLine: jest.fn(),
    listInvoiceLines: jest.fn(),
    setInvoiceLineBatch: jest.fn(),
    updatePaidAmount: jest.fn(),
    insertReturn: jest.fn(),
    findReturnById: jest.fn(),
    lockReturnForUpdate: jest.fn(),
    markReturnPosted: jest.fn(),
    insertReturnLine: jest.fn(),
    listReturnLines: jest.fn(),
    sumPostedReturnedBaseQty: jest.fn(),
    listInvoicePaidAmounts: jest.fn(),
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

describe('ProcurementService', () => {
  let service: ProcurementService;
  let repository: Mocked<ProcurementRepository>;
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
        ProcurementService,
        { provide: ProcurementRepository, useValue: repository },
        { provide: CatalogService, useValue: catalog },
        { provide: InventoryService, useValue: inventory },
        { provide: PartiesService, useValue: parties },
        { provide: AuditService, useValue: audit },
        { provide: TRANSACTION_RUNNER, useValue: transactionRunner },
      ],
    }).compile();

    service = module.get<ProcurementService>(ProcurementService);

    catalog.getItem.mockResolvedValue(item);
    catalog.getConversionFactor.mockResolvedValue('1000');
    inventory.getWarehouse.mockResolvedValue(warehouse);
    parties.findById.mockResolvedValue(supplier);
    parties.lockForUpdate.mockResolvedValue(supplier);
    parties.adjustBalance.mockResolvedValue(supplier);
  });

  describe('createPurchaseInvoice', () => {
    const dto = {
      supplierId,
      warehouseId,
      invoiceDate: '2026-01-01',
      landedCostExtra: '5',
      landedCostMethod: 'BY_VALUE' as const,
      createdBy: userId,
      lines: [
        { itemId, itemUomId: uomId, enteredQty: '2', unitPrice: '10.5' },
        { itemId, itemUomId: uomId, enteredQty: '3', unitPrice: '20' },
      ],
    };

    it('computes exact totals and allocates landed cost without losing cents', async () => {
      repository.insertInvoice.mockResolvedValue(invoice);
      repository.insertInvoiceLine
        .mockResolvedValueOnce(invoiceLine)
        .mockResolvedValueOnce({ ...invoiceLine, id: lineTwoId, lineNo: 2 });

      await service.createPurchaseInvoice(dto);

      expect(repository.insertInvoice).toHaveBeenCalledWith(
        expect.objectContaining({
          totalAmount: '86.0000',
          landedCostExtra: '5.0000',
          landedCostMethod: 'BY_VALUE',
        }),
        transactionRunner.client,
      );
      expect(repository.insertInvoiceLine).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          baseQty: '2000.000000',
          allocatedLandedCost: '1.2962',
          effectiveBaseCost: '0.011148',
          lineNo: 1,
        }),
        transactionRunner.client,
      );
      expect(repository.insertInvoiceLine).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          baseQty: '3000.000000',
          allocatedLandedCost: '3.7038',
          effectiveBaseCost: '0.021235',
          lineNo: 2,
        }),
        transactionRunner.client,
      );
    });

    it('rejects weight-based landed cost until weight data exists', async () => {
      await expect(
        service.createPurchaseInvoice({ ...dto, landedCostMethod: 'BY_WEIGHT' }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertInvoice).not.toHaveBeenCalled();
    });

    it('rejects a party that is not a supplier', async () => {
      parties.findById.mockResolvedValue({ ...supplier, type: 'CUSTOMER' });

      await expect(service.createPurchaseInvoice(dto)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(repository.insertInvoice).not.toHaveBeenCalled();
    });
  });

  describe('postPurchaseInvoice', () => {
    beforeEach(() => {
      repository.lockInvoiceForUpdate.mockResolvedValue(invoice);
      repository.listInvoiceLines.mockResolvedValue([invoiceLine]);
      inventory.recordInbound.mockResolvedValue(movement);
      repository.setInvoiceLineBatch.mockResolvedValue({ ...invoiceLine, batchId });
      repository.markInvoicePosted.mockResolvedValue(postedInvoice);
    });

    it('creates inbound stock, attaches the batch, posts, and updates the supplier payable', async () => {
      await service.postPurchaseInvoice(invoiceId);

      const tx = transactionRunner.contexts[0];
      expect(inventory.recordInbound).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId,
          itemId,
          quantity: invoiceLine.baseQty,
          unitCost: invoiceLine.effectiveBaseCost,
          movementType: 'PURCHASE_IN',
          refId: invoiceId,
          sourceLineId: lineId,
          createdBy: userId,
        }),
        tx,
      );
      expect(repository.setInvoiceLineBatch).toHaveBeenCalledWith(
        lineId,
        batchId,
        transactionRunner.client,
      );
      expect(repository.markInvoicePosted).toHaveBeenCalledWith(
        invoiceId,
        transactionRunner.client,
      );
      expect(parties.adjustBalance).toHaveBeenCalledWith(
        supplierId,
        '-86',
        transactionRunner.client,
      );
    });

    it('skips inbound stock for non-stocked items but still posts', async () => {
      catalog.getItem.mockResolvedValue({ ...item, itemType: 'NON_STOCKED' });

      await service.postPurchaseInvoice(invoiceId);

      expect(inventory.recordInbound).not.toHaveBeenCalled();
      expect(repository.markInvoicePosted).toHaveBeenCalled();
    });

    it('rejects posting an invoice that is not DRAFT', async () => {
      repository.lockInvoiceForUpdate.mockResolvedValue(postedInvoice);

      await expect(service.postPurchaseInvoice(invoiceId)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(inventory.recordInbound).not.toHaveBeenCalled();
    });

    it('reuses an externally provided TransactionContext', async () => {
      const externalClient = { query: jest.fn() } as unknown as PoolClient;
      const externalContext: TransactionContext = { id: 'external-tx', client: externalClient };

      await service.postPurchaseInvoice(invoiceId, externalContext);

      expect(transactionRunner.contexts).toHaveLength(0);
      expect(repository.lockInvoiceForUpdate).toHaveBeenCalledWith(invoiceId, externalClient);
      expect(parties.adjustBalance).toHaveBeenCalledWith(supplierId, '-86', externalClient);
    });
  });

  describe('createPurchaseReturn', () => {
    it('rejects a line that does not belong to the invoice', async () => {
      repository.findInvoiceById.mockResolvedValue(postedInvoice);
      repository.listInvoiceLines.mockResolvedValue([invoiceLine]);

      await expect(
        service.createPurchaseReturn({
          purchaseInvoiceId: invoiceId,
          createdBy: userId,
          lines: [{ purchaseInvoiceItemId: lineTwoId, baseQty: '10' }],
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(repository.insertReturn).not.toHaveBeenCalled();
    });

    it('rejects an original line without a batch', async () => {
      repository.findInvoiceById.mockResolvedValue(postedInvoice);
      repository.listInvoiceLines.mockResolvedValue([invoiceLine]);

      await expect(
        service.createPurchaseReturn({
          purchaseInvoiceId: invoiceId,
          createdBy: userId,
          lines: [{ purchaseInvoiceItemId: lineId, baseQty: '10' }],
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
    });
  });

  describe('postPurchaseReturn', () => {
    beforeEach(() => {
      repository.lockReturnForUpdate.mockResolvedValue(purchaseReturn);
      repository.lockInvoiceForUpdate.mockResolvedValue(postedInvoice);
      repository.listReturnLines.mockResolvedValue([returnLine]);
      repository.listInvoiceLines.mockResolvedValue([invoiceLine]);
      inventory.issueFromBatch.mockResolvedValue({
        ...movement,
        movementType: 'PURCHASE_RETURN_OUT',
        refType: 'PURCHASE_RETURN',
        qtyChange: '-500.000000',
      });
      repository.markReturnPosted.mockResolvedValue({
        ...purchaseReturn,
        status: 'POSTED',
        postedAt: timestamp,
      });
    });

    it('rejects cumulative returns beyond the purchased quantity', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('1600.000000');

      await expect(service.postPurchaseReturn(returnId)).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(inventory.issueFromBatch).not.toHaveBeenCalled();
    });

    it('issues the batch-specific outbound, posts, and increases the supplier balance', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('0');

      await service.postPurchaseReturn(returnId);

      const tx = transactionRunner.contexts[0];
      expect(inventory.issueFromBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId,
          itemId,
          batchId,
          quantity: returnLine.baseQty,
          movementType: 'PURCHASE_RETURN_OUT',
          refId: returnId,
          sourceLineId: returnLineId,
          createdBy: userId,
        }),
        tx,
      );
      expect(repository.markReturnPosted).toHaveBeenCalledWith(returnId, transactionRunner.client);
      expect(parties.adjustBalance).toHaveBeenCalledWith(
        supplierId,
        '50.0000',
        transactionRunner.client,
      );
    });

    it('propagates inventory failures so the whole return rolls back', async () => {
      repository.sumPostedReturnedBaseQty.mockResolvedValue('0');
      inventory.issueFromBatch.mockRejectedValue(
        new InsufficientStockException('100.000000', '500.000000'),
      );

      await expect(service.postPurchaseReturn(returnId)).rejects.toBeInstanceOf(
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
