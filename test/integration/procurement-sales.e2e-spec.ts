import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import {
  DomainValidationException,
  InsufficientStockException,
} from '../../src/common/exceptions/domain-exceptions';
import { DatabaseService } from '../../src/database/database.service';
import { InventoryService } from '../../src/modules/inventory/services/inventory.service';
import { ProcurementService } from '../../src/modules/procurement/services/procurement.service';
import { SalesService } from '../../src/modules/sales/services/sales.service';
import { TreasuryService } from '../../src/modules/treasury/services/treasury.service';
import {
  requireRow,
  seedActor,
  seedAltItemUom,
  seedCategory,
  seedItem,
  seedParty,
  seedUom,
  seedWarehouse,
  type SeededActor,
  type SeededItem,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

function isoDateOffset(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

interface BalanceRow extends QueryResultRow {
  current_balance: string;
}

interface BatchCostRow extends QueryResultRow {
  unit_cost: string;
  initial_qty: string;
  remaining_qty: string;
}

interface RemainingRow extends QueryResultRow {
  remaining_qty: string;
}

interface MovementRow extends QueryResultRow {
  movement_type: string;
  ref_type: string;
  qty_change: string;
  cost_snapshot: string;
  balance_after: string;
}

interface InvoiceStateRow extends QueryResultRow {
  status: string;
  paid_amount: string;
  total_cogs: string;
  total_amount: string;
}

interface CountRow extends QueryResultRow {
  count: number;
}

describe('Procurement and Sales (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let procurementService: ProcurementService;
  let salesService: SalesService;
  let inventoryService: InventoryService;
  let treasuryService: TreasuryService;
  let actor: SeededActor;
  let warehouseId: string;
  let supplierId: string;
  let customerId: string;
  let item1: SeededItem;
  let item2: SeededItem;
  let altItemUomId: string;
  let categoryId: string;
  let baseUomId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    procurementService = app.get(ProcurementService);
    salesService = app.get(SalesService);
    inventoryService = app.get(InventoryService);
    treasuryService = app.get(TreasuryService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    categoryId = await seedCategory(db, { code: 'CAT1' });
    baseUomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    const altUomId = await seedUom(db, { code: 'BOX', dimension: 'COUNT' });
    item1 = await seedItem(db, { categoryId, baseUomId, sku: 'SKU1' });
    item2 = await seedItem(db, { categoryId, baseUomId, sku: 'SKU2' });
    const alt = await seedAltItemUom(db, {
      itemId: item1.itemId,
      uomId: altUomId,
      conversionFactor: '12',
    });
    altItemUomId = alt.itemUomId;
    warehouseId = await seedWarehouse(db, { code: 'WH1' });
    supplierId = await seedParty(db, { code: 'SUP1', type: 'SUPPLIER' });
    customerId = await seedParty(db, { code: 'CUS1', type: 'CUSTOMER' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  async function readPartyBalance(partyId: string): Promise<string> {
    const result = await db.query<BalanceRow>('SELECT current_balance FROM parties WHERE id = $1', [
      partyId,
    ]);
    return requireRow(result.rows, 'party balance').current_balance;
  }

  async function createSimplePostedPurchase(
    baseItemUomId: string,
    enteredQty = '10',
    unitPrice = '10',
  ): Promise<Awaited<ReturnType<ProcurementService['postPurchaseInvoice']>>> {
    const created = await procurementService.createPurchaseInvoice({
      supplierId,
      warehouseId,
      invoiceDate: '2026-01-10',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: baseItemUomId,
          enteredQty,
          unitPrice,
        },
      ],
    });
    return procurementService.postPurchaseInvoice(created.invoice.id);
  }

  it('creates and posts a purchase invoice with BY_VALUE landed costs and UoM conversion', async () => {
    const created = await procurementService.createPurchaseInvoice({
      supplierId,
      warehouseId,
      invoiceDate: '2026-01-10',
      landedCostExtra: '63',
      landedCostMethod: 'BY_VALUE',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: altItemUomId,
          enteredQty: '2',
          unitPrice: '96',
        },
        {
          itemId: item2.itemId,
          itemUomId: item2.baseItemUomId,
          enteredQty: '6',
          unitPrice: '10',
        },
      ],
    });

    expect(created.invoice).toMatchObject({
      status: 'DRAFT',
      totalAmount: '315.0000',
      landedCostExtra: '63.0000',
      landedCostMethod: 'BY_VALUE',
    });
    expect(created.lines).toHaveLength(2);
    expect(created.lines[0]).toMatchObject({
      itemId: item1.itemId,
      itemUomId: altItemUomId,
      enteredQty: '2.000000',
      baseQty: '24.000000',
      unitPrice: '96.0000',
      allocatedLandedCost: '48.0000',
      effectiveBaseCost: '10.000000',
    });
    expect(created.lines[1]).toMatchObject({
      itemId: item2.itemId,
      itemUomId: item2.baseItemUomId,
      enteredQty: '6.000000',
      baseQty: '6.000000',
      unitPrice: '10.0000',
      allocatedLandedCost: '15.0000',
      effectiveBaseCost: '12.500000',
    });

    const posted = await procurementService.postPurchaseInvoice(created.invoice.id);

    expect(posted.invoice).toMatchObject({ status: 'POSTED' });
    expect(posted.invoice.postedAt).not.toBeNull();
    expect(posted.lines[0]?.batchId).not.toBeNull();
    expect(posted.lines[1]?.batchId).not.toBeNull();

    const firstBatch = await db.query<BatchCostRow>(
      'SELECT unit_cost, initial_qty, remaining_qty FROM inventory_batches WHERE id = $1',
      [posted.lines[0]?.batchId],
    );
    expect(requireRow(firstBatch.rows, 'first batch')).toEqual({
      unit_cost: '10.000000',
      initial_qty: '24.000000',
      remaining_qty: '24.000000',
    });
    const secondBatch = await db.query<BatchCostRow>(
      'SELECT unit_cost, initial_qty, remaining_qty FROM inventory_batches WHERE id = $1',
      [posted.lines[1]?.batchId],
    );
    expect(requireRow(secondBatch.rows, 'second batch')).toEqual({
      unit_cost: '12.500000',
      initial_qty: '6.000000',
      remaining_qty: '6.000000',
    });

    const movements = await db.query<MovementRow>(
      `SELECT movement_type, ref_type, qty_change, cost_snapshot, balance_after
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [created.invoice.id],
    );
    expect(movements.rows).toEqual([
      {
        movement_type: 'PURCHASE_IN',
        ref_type: 'PURCHASE_INVOICE',
        qty_change: '24.000000',
        cost_snapshot: '10.000000',
        balance_after: '24.000000',
      },
      {
        movement_type: 'PURCHASE_IN',
        ref_type: 'PURCHASE_INVOICE',
        qty_change: '6.000000',
        cost_snapshot: '12.500000',
        balance_after: '6.000000',
      },
    ]);
    expect(await readPartyBalance(supplierId)).toBe('-315.0000');
  });

  it('allocates BY_QUANTITY landed costs by entered quantity and computes base costs', async () => {
    const created = await procurementService.createPurchaseInvoice({
      supplierId,
      warehouseId,
      invoiceDate: '2026-01-11',
      landedCostExtra: '6',
      landedCostMethod: 'BY_QUANTITY',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: item1.baseItemUomId,
          enteredQty: '4',
          unitPrice: '10',
        },
        {
          itemId: item2.itemId,
          itemUomId: item2.baseItemUomId,
          enteredQty: '2',
          unitPrice: '5',
        },
      ],
    });

    expect(created.invoice).toMatchObject({
      totalAmount: '56.0000',
      landedCostExtra: '6.0000',
      landedCostMethod: 'BY_QUANTITY',
    });
    expect(created.lines[0]).toMatchObject({
      baseQty: '4.000000',
      allocatedLandedCost: '4.0000',
      effectiveBaseCost: '11.000000',
    });
    expect(created.lines[1]).toMatchObject({
      baseQty: '2.000000',
      allocatedLandedCost: '2.0000',
      effectiveBaseCost: '6.000000',
    });
  });

  it('rejects invalid landed cost combinations', async () => {
    await expect(
      procurementService.createPurchaseInvoice({
        supplierId,
        warehouseId,
        invoiceDate: '2026-01-10',
        landedCostExtra: '10',
        createdBy: actor.userId,
        lines: [
          {
            itemId: item1.itemId,
            itemUomId: item1.baseItemUomId,
            enteredQty: '1',
            unitPrice: '10',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    await expect(
      procurementService.createPurchaseInvoice({
        supplierId,
        warehouseId,
        invoiceDate: '2026-01-10',
        landedCostExtra: '10',
        landedCostMethod: 'BY_WEIGHT',
        createdBy: actor.userId,
        lines: [
          {
            itemId: item1.itemId,
            itemUomId: item1.baseItemUomId,
            enteredQty: '1',
            unitPrice: '10',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);
  });

  it('posts purchase returns within purchased quantity and rejects over-returns', async () => {
    const posted = await createSimplePostedPurchase(item1.baseItemUomId);
    const originalLineId = requireRow(posted.lines, 'purchase line').id;
    const originalBatchId = requireRow(posted.lines, 'purchase line batch').batchId;
    expect(await readPartyBalance(supplierId)).toBe('-100.0000');

    const draftReturn = await procurementService.createPurchaseReturn({
      purchaseInvoiceId: posted.invoice.id,
      returnDate: '2026-01-12',
      createdBy: actor.userId,
      lines: [{ purchaseInvoiceItemId: originalLineId, baseQty: '3' }],
    });

    expect(draftReturn.purchaseReturn).toMatchObject({
      status: 'DRAFT',
      totalAmount: '30.0000',
    });
    expect(draftReturn.lines[0]).toMatchObject({
      purchaseInvoiceItemId: originalLineId,
      batchId: originalBatchId,
      baseQty: '3.000000',
      lineTotal: '30.0000',
    });

    const postedReturn = await procurementService.postPurchaseReturn(draftReturn.purchaseReturn.id);
    expect(postedReturn.purchaseReturn).toMatchObject({ status: 'POSTED' });

    const batchAfterReturn = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [originalBatchId],
    );
    expect(requireRow(batchAfterReturn.rows, 'batch').remaining_qty).toBe('7.000000');
    expect(await readPartyBalance(supplierId)).toBe('-70.0000');

    const movements = await db.query<MovementRow>(
      `SELECT movement_type, ref_type, qty_change, cost_snapshot, balance_after
         FROM stock_movements
        WHERE ref_id = $1 AND movement_type = 'PURCHASE_RETURN_OUT'`,
      [draftReturn.purchaseReturn.id],
    );
    expect(movements.rows).toEqual([
      {
        movement_type: 'PURCHASE_RETURN_OUT',
        ref_type: 'PURCHASE_RETURN',
        qty_change: '-3.000000',
        cost_snapshot: '10.000000',
        balance_after: '7.000000',
      },
    ]);

    const overReturn = await procurementService.createPurchaseReturn({
      purchaseInvoiceId: posted.invoice.id,
      returnDate: '2026-01-13',
      createdBy: actor.userId,
      lines: [{ purchaseInvoiceItemId: originalLineId, baseQty: '8' }],
    });
    await expect(
      procurementService.postPurchaseReturn(overReturn.purchaseReturn.id),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const overState = await db.query<QueryResultRow>(
      'SELECT status, total_amount FROM purchase_returns WHERE id = $1',
      [overReturn.purchaseReturn.id],
    );
    expect(requireRow(overState.rows, 'over return').status).toBe('DRAFT');
    expect(await readPartyBalance(supplierId)).toBe('-70.0000');
    const batchAfterFailure = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [originalBatchId],
    );
    expect(requireRow(batchAfterFailure.rows, 'batch').remaining_qty).toBe('7.000000');
  });

  it('allocates purchase payments to paid_amount and skips non-matching payment directions', async () => {
    const posted = await createSimplePostedPurchase(item1.baseItemUomId);
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'OUT',
      partyId: supplierId,
      accountId: account.id,
      amount: '200',
      createdBy: actor.userId,
    });

    await treasuryService.allocatePayment(payment.id, {
      invoiceType: 'PURCHASE',
      invoiceId: posted.invoice.id,
      allocatedAmount: '40',
    });
    const paidAfterFirst = await db.query<QueryResultRow>(
      'SELECT paid_amount FROM purchase_invoices WHERE id = $1',
      [posted.invoice.id],
    );
    expect(requireRow(paidAfterFirst.rows, 'purchase invoice').paid_amount).toBe('40.0000');

    const secondPayment = await treasuryService.createPayment({
      direction: 'OUT',
      partyId: supplierId,
      accountId: account.id,
      amount: '200',
      createdBy: actor.userId,
    });

    await expect(
      treasuryService.allocatePayment(secondPayment.id, {
        invoiceType: 'PURCHASE',
        invoiceId: posted.invoice.id,
        allocatedAmount: '70',
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const paidAfterFailure = await db.query<QueryResultRow>(
      'SELECT paid_amount FROM purchase_invoices WHERE id = $1',
      [posted.invoice.id],
    );
    expect(requireRow(paidAfterFailure.rows, 'purchase invoice').paid_amount).toBe('40.0000');

    const allocationCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM payment_allocations WHERE payment_id = $1',
      [payment.id],
    );
    expect(requireRow(allocationCount.rows, 'allocations').count).toBe(1);
  });

  it('posts a sales invoice with FEFO COGS, UoM conversion, and customer receivable', async () => {
    const early = await inventoryService.recordInbound({
      warehouseId,
      itemId: item1.itemId,
      quantity: '5',
      unitCost: '4',
      batchNumber: 'EARLY',
      expiryDate: isoDateOffset(10),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const late = await inventoryService.recordInbound({
      warehouseId,
      itemId: item1.itemId,
      quantity: '10',
      unitCost: '6',
      batchNumber: 'LATE',
      expiryDate: isoDateOffset(30),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    const created = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-01-20',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: altItemUomId,
          enteredQty: '1',
          unitSellPrice: '120',
        },
      ],
    });

    expect(created.invoice).toMatchObject({
      status: 'DRAFT',
      totalAmount: '120.0000',
      totalCogs: '0.0000',
    });
    expect(created.lines[0]).toMatchObject({
      itemId: item1.itemId,
      itemUomId: altItemUomId,
      enteredQty: '1.000000',
      baseQty: '12.000000',
      unitSellPrice: '120.0000',
      lineTotal: '120.0000',
    });

    const posted = await salesService.postSalesInvoice(created.invoice.id);

    expect(posted.invoice).toMatchObject({
      status: 'POSTED',
      totalCogs: '62.0000',
    });
    expect(posted.itemBatches).toHaveLength(2);
    expect(posted.itemBatches[0]).toMatchObject({
      batchId: early.batchId,
      deductedBaseQty: '5.000000',
      unitCostPrice: '4.000000',
      lineCogs: '20.0000',
    });
    expect(posted.itemBatches[1]).toMatchObject({
      batchId: late.batchId,
      deductedBaseQty: '7.000000',
      unitCostPrice: '6.000000',
      lineCogs: '42.0000',
    });
    expect(await readPartyBalance(customerId)).toBe('120.0000');

    const earlyBalance = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [early.batchId],
    );
    expect(requireRow(earlyBalance.rows, 'early batch').remaining_qty).toBe('0.000000');
    const lateBalance = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [late.batchId],
    );
    expect(requireRow(lateBalance.rows, 'late batch').remaining_qty).toBe('3.000000');

    const movements = await db.query<MovementRow>(
      `SELECT movement_type, ref_type, qty_change, cost_snapshot, balance_after
         FROM stock_movements
        WHERE ref_id = $1 AND movement_type = 'SALES_OUT'
        ORDER BY id`,
      [created.invoice.id],
    );
    expect(movements.rows).toEqual([
      {
        movement_type: 'SALES_OUT',
        ref_type: 'SALES_INVOICE',
        qty_change: '-5.000000',
        cost_snapshot: '4.000000',
        balance_after: '0.000000',
      },
      {
        movement_type: 'SALES_OUT',
        ref_type: 'SALES_INVOICE',
        qty_change: '-7.000000',
        cost_snapshot: '6.000000',
        balance_after: '3.000000',
      },
    ]);
  });

  it('rolls back a sales posting when stock is insufficient', async () => {
    const batch = await inventoryService.recordInbound({
      warehouseId,
      itemId: item1.itemId,
      quantity: '5',
      unitCost: '4',
      batchNumber: 'BATCH-1',
      expiryDate: isoDateOffset(30),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const created = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-01-20',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: item1.baseItemUomId,
          enteredQty: '10',
          unitSellPrice: '10',
        },
      ],
    });

    await expect(salesService.postSalesInvoice(created.invoice.id)).rejects.toBeInstanceOf(
      InsufficientStockException,
    );

    const invoice = await db.query<InvoiceStateRow>(
      'SELECT status, paid_amount, total_cogs, total_amount FROM sales_invoices WHERE id = $1',
      [created.invoice.id],
    );
    expect(requireRow(invoice.rows, 'sales invoice')).toMatchObject({
      status: 'DRAFT',
      total_cogs: '0.0000',
    });
    const allocations = await db.query<CountRow>(
      `SELECT count(*)::int AS count
         FROM sales_invoice_item_batches sib
         JOIN sales_invoice_items sii ON sii.id = sib.sales_invoice_item_id
        WHERE sii.sales_invoice_id = $1`,
      [created.invoice.id],
    );
    expect(requireRow(allocations.rows, 'allocations').count).toBe(0);
    const movements = await db.query<CountRow>(
      `SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1`,
      [created.invoice.id],
    );
    expect(requireRow(movements.rows, 'movements').count).toBe(0);
    const balance = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [batch.batchId],
    );
    expect(requireRow(balance.rows, 'batch').remaining_qty).toBe('5.000000');
    expect(await readPartyBalance(customerId)).toBe('0.0000');
  });

  it('restocks sales returns at sale value into the original batch and rejects cumulative over-returns', async () => {
    const original = await inventoryService.recordInbound({
      warehouseId,
      itemId: item1.itemId,
      quantity: '10',
      unitCost: '5',
      batchNumber: 'ORIGINAL',
      expiryDate: isoDateOffset(30),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const createdInvoice = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-01-20',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: item1.baseItemUomId,
          enteredQty: '4',
          unitSellPrice: '10',
        },
      ],
    });
    const postedInvoice = await salesService.postSalesInvoice(createdInvoice.invoice.id);
    const allocationId = requireRow(postedInvoice.itemBatches, 'sales allocation').id;
    expect(await readPartyBalance(customerId)).toBe('40.0000');

    const draftReturn = await salesService.createSalesReturn({
      salesInvoiceId: postedInvoice.invoice.id,
      returnDate: '2026-01-21',
      createdBy: actor.userId,
      lines: [{ salesInvoiceItemBatchId: allocationId, baseQty: '2' }],
    });

    expect(draftReturn.salesReturn).toMatchObject({
      status: 'DRAFT',
      totalAmount: '20.0000',
    });
    expect(draftReturn.lines[0]).toMatchObject({
      salesInvoiceItemBatchId: allocationId,
      baseQty: '2.000000',
      lineTotal: '20.0000',
    });

    const postedReturn = await salesService.postSalesReturn(draftReturn.salesReturn.id);
    expect(postedReturn.salesReturn).toMatchObject({ status: 'POSTED' });

    expect(await readPartyBalance(customerId)).toBe('20.0000');
    const originalRemaining = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [original.batchId],
    );
    expect(requireRow(originalRemaining.rows, 'original batch').remaining_qty).toBe('8.000000');

    const restockMovements = await db.query<MovementRow & { batch_id: string }>(
      `SELECT movement_type, ref_type, qty_change, cost_snapshot, balance_after, batch_id
         FROM stock_movements
        WHERE ref_id = $1 AND movement_type = 'SALES_RETURN_IN'`,
      [draftReturn.salesReturn.id],
    );
    const restock = requireRow(restockMovements.rows, 'restock movement');
    expect(restock).toMatchObject({
      movement_type: 'SALES_RETURN_IN',
      ref_type: 'SALES_RETURN',
      qty_change: '2.000000',
      cost_snapshot: '5.000000',
      balance_after: '8.000000',
      batch_id: original.batchId,
    });
    const restockedBatch = await db.query<BatchCostRow>(
      `SELECT unit_cost, initial_qty, remaining_qty
         FROM inventory_batches
        WHERE id = $1`,
      [restock.batch_id],
    );
    expect(requireRow(restockedBatch.rows, 'restocked batch')).toEqual({
      unit_cost: '5.000000',
      initial_qty: '10.000000',
      remaining_qty: '8.000000',
    });
    const batchCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM inventory_batches WHERE item_id = $1',
      [item1.itemId],
    );
    expect(requireRow(batchCount.rows, 'batch count').count).toBe(1);

    const invoiceAfterReturn = await db.query<InvoiceStateRow>(
      'SELECT status, paid_amount, total_cogs, total_amount FROM sales_invoices WHERE id = $1',
      [postedInvoice.invoice.id],
    );
    expect(requireRow(invoiceAfterReturn.rows, 'sales invoice after return')).toMatchObject({
      status: 'POSTED',
      total_cogs: '20.0000',
    });

    await expect(
      salesService.createSalesReturn({
        salesInvoiceId: postedInvoice.invoice.id,
        returnDate: '2026-01-22',
        createdBy: actor.userId,
        lines: [{ salesInvoiceItemBatchId: allocationId, baseQty: '3' }],
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    expect(await readPartyBalance(customerId)).toBe('20.0000');
  });

  it('validates cumulative return quantities across all lines when posting a draft return', async () => {
    await inventoryService.recordInbound({
      warehouseId,
      itemId: item1.itemId,
      quantity: '10',
      unitCost: '5',
      batchNumber: 'ORIGINAL',
      expiryDate: isoDateOffset(30),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const createdInvoice = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-01-20',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: item1.baseItemUomId,
          enteredQty: '4',
          unitSellPrice: '10',
        },
      ],
    });
    const postedInvoice = await salesService.postSalesInvoice(createdInvoice.invoice.id);
    const allocationId = requireRow(postedInvoice.itemBatches, 'sales allocation').id;
    const draftReturn = await salesService.createSalesReturn({
      salesInvoiceId: postedInvoice.invoice.id,
      returnDate: '2026-01-21',
      createdBy: actor.userId,
      lines: [
        { salesInvoiceItemBatchId: allocationId, baseQty: '1' },
        { salesInvoiceItemBatchId: allocationId, baseQty: '1' },
      ],
    });

    for (const line of draftReturn.lines) {
      await db.query('UPDATE sales_return_items SET base_qty = $2 WHERE id = $1', [line.id, '3']);
    }

    await expect(salesService.postSalesReturn(draftReturn.salesReturn.id)).rejects.toBeInstanceOf(
      DomainValidationException,
    );

    expect(await readPartyBalance(customerId)).toBe('40.0000');
    const state = await db.query<QueryResultRow>('SELECT status FROM sales_returns WHERE id = $1', [
      draftReturn.salesReturn.id,
    ]);
    expect(requireRow(state.rows, 'over-return draft').status).toBe('DRAFT');
    const restockCount = await db.query<CountRow>(
      `SELECT count(*)::int AS count
         FROM stock_movements
        WHERE ref_id = $1 AND movement_type = 'SALES_RETURN_IN'`,
      [draftReturn.salesReturn.id],
    );
    expect(requireRow(restockCount.rows, 'restock count').count).toBe(0);
  });

  it('creates a fallback batch when the original allocation batch is disposed', async () => {
    const original = await inventoryService.recordInbound({
      warehouseId,
      itemId: item1.itemId,
      quantity: '10',
      unitCost: '5',
      batchNumber: 'ORIGINAL',
      expiryDate: isoDateOffset(30),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const createdInvoice = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-01-20',
      createdBy: actor.userId,
      lines: [
        {
          itemId: item1.itemId,
          itemUomId: item1.baseItemUomId,
          enteredQty: '4',
          unitSellPrice: '10',
        },
      ],
    });
    const postedInvoice = await salesService.postSalesInvoice(createdInvoice.invoice.id);
    const allocationId = requireRow(postedInvoice.itemBatches, 'sales allocation').id;
    await db.query("UPDATE inventory_batches SET status = 'DISPOSED' WHERE id = $1", [
      original.batchId,
    ]);

    const draftReturn = await salesService.createSalesReturn({
      salesInvoiceId: postedInvoice.invoice.id,
      returnDate: '2026-01-21',
      createdBy: actor.userId,
      lines: [{ salesInvoiceItemBatchId: allocationId, baseQty: '2' }],
    });
    await salesService.postSalesReturn(draftReturn.salesReturn.id);

    expect(await readPartyBalance(customerId)).toBe('20.0000');
    const movementResult = await db.query<MovementRow & { batch_id: string }>(
      `SELECT movement_type, ref_type, qty_change, cost_snapshot, balance_after, batch_id
         FROM stock_movements
        WHERE ref_id = $1 AND movement_type = 'SALES_RETURN_IN'`,
      [draftReturn.salesReturn.id],
    );
    const restock = requireRow(movementResult.rows, 'fallback restock movement');
    expect(restock).toMatchObject({
      qty_change: '2.000000',
      cost_snapshot: '5.000000',
      balance_after: '2.000000',
    });
    expect(restock.batch_id).not.toBe(original.batchId);

    const fallbackBatch = await db.query<BatchCostRow & { batch_number: string; status: string }>(
      `SELECT batch_number, unit_cost, initial_qty, remaining_qty, status
         FROM inventory_batches
        WHERE id = $1`,
      [restock.batch_id],
    );
    expect(requireRow(fallbackBatch.rows, 'fallback batch')).toEqual({
      batch_number: `${draftReturn.salesReturn.docNo}-L1`,
      unit_cost: '5.000000',
      initial_qty: '2.000000',
      remaining_qty: '2.000000',
      status: 'ACTIVE',
    });
    const originalAfter = await db.query<RemainingRow & { status: string }>(
      'SELECT remaining_qty, status FROM inventory_batches WHERE id = $1',
      [original.batchId],
    );
    expect(requireRow(originalAfter.rows, 'original batch after fallback')).toEqual({
      remaining_qty: '6.000000',
      status: 'DISPOSED',
    });
  });

  it('posts SERVICE and NON_STOCKED sales lines without allocations or stock movements', async () => {
    const serviceItem = await seedItem(db, {
      categoryId,
      baseUomId,
      sku: 'SRV1',
      itemType: 'SERVICE',
    });
    const nonStockedItem = await seedItem(db, {
      categoryId,
      baseUomId,
      sku: 'NS1',
      itemType: 'NON_STOCKED',
    });

    const created = await salesService.createSalesInvoice({
      customerId,
      warehouseId,
      saleChannel: 'RETAIL',
      invoiceDate: '2026-01-20',
      createdBy: actor.userId,
      lines: [
        {
          itemId: serviceItem.itemId,
          itemUomId: serviceItem.baseItemUomId,
          enteredQty: '2',
          unitSellPrice: '15',
        },
        {
          itemId: nonStockedItem.itemId,
          itemUomId: nonStockedItem.baseItemUomId,
          enteredQty: '1',
          unitSellPrice: '5',
        },
      ],
    });
    expect(created.invoice.totalAmount).toBe('35.0000');

    const posted = await salesService.postSalesInvoice(created.invoice.id);

    expect(posted.invoice).toMatchObject({ status: 'POSTED', totalCogs: '0.0000' });
    expect(posted.itemBatches).toEqual([]);
    expect(await readPartyBalance(customerId)).toBe('35.0000');
    const allocations = await db.query<CountRow>(
      `SELECT count(*)::int AS count
         FROM sales_invoice_item_batches sib
         JOIN sales_invoice_items sii ON sii.id = sib.sales_invoice_item_id
        WHERE sii.sales_invoice_id = $1`,
      [created.invoice.id],
    );
    expect(requireRow(allocations.rows, 'sales allocations').count).toBe(0);
    const movements = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE ref_id = $1',
      [created.invoice.id],
    );
    expect(requireRow(movements.rows, 'stock movements').count).toBe(0);
  });
});
