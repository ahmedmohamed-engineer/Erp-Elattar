import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import {
  DomainValidationException,
  DuplicateResourceException,
  InsufficientStockException,
} from '../../src/common/exceptions/domain-exceptions';
import { DatabaseService } from '../../src/database/database.service';
import { InventoryService } from '../../src/modules/inventory/services/inventory.service';
import {
  requireRow,
  seedActor,
  seedAltItemUom,
  seedCategory,
  seedItem,
  seedParty,
  seedPostedPurchaseReturnRef,
  seedPostedSalesInvoiceRef,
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

interface BatchBalanceRow extends QueryResultRow {
  id: string;
  remaining_qty: string;
}

interface MovementRow extends QueryResultRow {
  batch_id: string;
  qty_change: string;
  cost_snapshot: string;
  balance_after: string;
}

interface CountRow extends QueryResultRow {
  count: number;
}

describe('Inventory (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let inventoryService: InventoryService;
  let actor: SeededActor;
  let item: SeededItem;
  let warehouseId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    inventoryService = app.get(InventoryService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    const categoryId = await seedCategory(db, { code: 'CAT1' });
    const baseUomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    item = await seedItem(db, { categoryId, baseUomId, sku: 'SKU1' });
    warehouseId = await seedWarehouse(db, { code: 'WH1' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  it('records inbound stock with UoM conversion into the new layer', async () => {
    const boxUomId = await seedUom(db, { code: 'BOX', dimension: 'COUNT' });
    await seedAltItemUom(db, { itemId: item.itemId, uomId: boxUomId, conversionFactor: '12' });

    const movement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '2',
      uomId: boxUomId,
      unitCost: '4.5',
      batchNumber: 'BATCH-BOX',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    expect(movement).toMatchObject({
      movementType: 'OPENING_BALANCE',
      refType: 'OPENING_BALANCE',
      refId: null,
      qtyChange: '24.000000',
      costSnapshot: '4.500000',
      balanceAfter: '24.000000',
    });

    const batch = await inventoryService.listBatches({
      warehouseId,
      itemId: item.itemId,
    });
    expect(batch).toHaveLength(1);
    expect(batch[0]).toMatchObject({
      id: movement.batchId,
      batchNumber: 'BATCH-BOX',
      unitCost: '4.500000',
      initialQty: '24.000000',
      remainingQty: '24.000000',
    });
  });

  it('allocates outbound stock in FEFO order and skips expired layers', async () => {
    const expired = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '3',
      batchNumber: 'EXPIRED',
      expiryDate: isoDateOffset(-1),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const early = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '5',
      unitCost: '5',
      batchNumber: 'EARLY',
      expiryDate: isoDateOffset(30),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const late = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '7',
      batchNumber: 'LATE',
      expiryDate: isoDateOffset(60),
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    const invoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
    });

    const result = await inventoryService.issueStockFefo({
      warehouseId,
      itemId: item.itemId,
      quantity: '8',
      movementType: 'SALES_OUT',
      refId: invoiceId,
      createdBy: actor.userId,
    });

    expect(result.allocations.map((allocation) => allocation.batchId)).toEqual([
      early.batchId,
      late.batchId,
    ]);
    expect(result.allocations.map((allocation) => allocation.unitCost)).toEqual([
      '5.000000',
      '7.000000',
    ]);

    const balances = await db.query<BatchBalanceRow>(
      `SELECT id, remaining_qty FROM inventory_batches
        WHERE warehouse_id = $1 AND item_id = $2
        ORDER BY remaining_qty DESC, id`,
      [warehouseId, item.itemId],
    );
    const balanceById = new Map(balances.rows.map((row) => [row.id, row.remaining_qty]));
    expect(balanceById.get(expired.batchId)).toBe('10.000000');
    expect(balanceById.get(early.batchId)).toBe('0.000000');
    expect(balanceById.get(late.batchId)).toBe('7.000000');

    const movements = await db.query<MovementRow>(
      `SELECT batch_id, qty_change, cost_snapshot, balance_after
         FROM stock_movements
        WHERE ref_id = $1
        ORDER BY id`,
      [invoiceId],
    );
    expect(movements.rows).toEqual([
      {
        batch_id: early.batchId,
        qty_change: '-5.000000',
        cost_snapshot: '5.000000',
        balance_after: '0.000000',
      },
      {
        batch_id: late.batchId,
        qty_change: '-3.000000',
        cost_snapshot: '7.000000',
        balance_after: '7.000000',
      },
    ]);
  });

  it('rolls back partial FEFO allocations when stock is insufficient', async () => {
    const batch = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '5',
      unitCost: '5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const invoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
    });

    await expect(
      inventoryService.issueStockFefo({
        warehouseId,
        itemId: item.itemId,
        quantity: '6',
        movementType: 'SALES_OUT',
        refId: invoiceId,
        createdBy: actor.userId,
      }),
    ).rejects.toBeInstanceOf(InsufficientStockException);

    const batchCount = await db.query<CountRow>(
      `SELECT count(*)::int AS count FROM stock_movements WHERE batch_id = $1 AND ref_id = $2`,
      [batch.batchId, invoiceId],
    );
    expect(requireRow(batchCount.rows, 'movement count').count).toBe(0);

    const remaining = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [batch.batchId],
    );
    expect(requireRow(remaining.rows, 'remaining').remaining_qty).toBe('5.000000');
  });

  it('issues from a specific batch and rejects quantities above its balance', async () => {
    const batchA = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '4.25',
      batchNumber: 'A',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '5.5',
      batchNumber: 'B',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const supplierId = await seedParty(db, { code: 'SUP1', type: 'SUPPLIER' });
    const { purchaseReturnId } = await seedPostedPurchaseReturnRef(db, {
      supplierId,
      warehouseId,
      createdBy: actor.userId,
    });

    const movement = await inventoryService.issueFromBatch({
      warehouseId,
      itemId: item.itemId,
      batchId: batchA.batchId,
      quantity: '3',
      movementType: 'PURCHASE_RETURN_OUT',
      refId: purchaseReturnId,
      createdBy: actor.userId,
    });

    expect(movement).toMatchObject({
      batchId: batchA.batchId,
      movementType: 'PURCHASE_RETURN_OUT',
      refType: 'PURCHASE_RETURN',
      refId: purchaseReturnId,
      qtyChange: '-3.000000',
      costSnapshot: '4.250000',
      balanceAfter: '7.000000',
    });

    const balance = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [batchA.batchId],
    );
    expect(requireRow(balance.rows, 'batch A').remaining_qty).toBe('7.000000');

    await expect(
      inventoryService.issueFromBatch({
        warehouseId,
        itemId: item.itemId,
        batchId: batchA.batchId,
        quantity: '8',
        movementType: 'PURCHASE_RETURN_OUT',
        refId: purchaseReturnId,
        createdBy: actor.userId,
      }),
    ).rejects.toBeInstanceOf(InsufficientStockException);

    const unchanged = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [batchA.batchId],
    );
    expect(requireRow(unchanged.rows, 'batch A after failure').remaining_qty).toBe('7.000000');
  });

  it('reverses a movement once and rejects reversing a reversal', async () => {
    const inbound = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '2.5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    const reversal = await inventoryService.reverseMovement(inbound.id, {
      createdBy: actor.userId,
    });

    expect(reversal).toMatchObject({
      batchId: inbound.batchId,
      movementType: 'REVERSAL_OUT',
      refType: 'OPENING_BALANCE',
      refId: null,
      qtyChange: '-10.000000',
      costSnapshot: '2.500000',
      balanceAfter: '0.000000',
      reversesMovementId: inbound.id,
    });

    const balance = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [inbound.batchId],
    );
    expect(requireRow(balance.rows, 'batch').remaining_qty).toBe('0.000000');

    const original = await db.query<QueryResultRow>(
      'SELECT balance_after, qty_change FROM stock_movements WHERE id = $1::bigint',
      [inbound.id],
    );
    expect(requireRow(original.rows, 'original movement')).toMatchObject({
      balance_after: '10.000000',
      qty_change: '10.000000',
    });

    await expect(
      inventoryService.reverseMovement(inbound.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DuplicateResourceException);

    await expect(
      inventoryService.reverseMovement(reversal.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);
  });

  it('rejects directly reversing document-linked movements', async () => {
    const salesInvoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
    });
    const inbound = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '2.5',
      batchNumber: 'BATCH-SALES-SRC',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const outbound = await inventoryService.issueStockFefo({
      warehouseId,
      itemId: item.itemId,
      quantity: '4',
      movementType: 'SALES_OUT',
      refId: salesInvoiceId,
      createdBy: actor.userId,
    });
    const salesMovementId = requireRow(outbound.allocations, 'sales out allocation').movementId;

    await expect(
      inventoryService.reverseMovement(salesMovementId, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const supplierId = await seedParty(db, { code: 'SUP1', type: 'SUPPLIER' });
    const { purchaseInvoiceId } = await seedPostedPurchaseReturnRef(db, {
      supplierId,
      warehouseId,
      createdBy: actor.userId,
    });
    const purchaseIn = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '2',
      unitCost: '3',
      batchNumber: 'BATCH-PURCHASE-SRC',
      movementType: 'PURCHASE_IN',
      refId: purchaseInvoiceId,
      createdBy: actor.userId,
    });

    await expect(
      inventoryService.reverseMovement(purchaseIn.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const reversals = await db.query<CountRow>(
      `SELECT count(*)::int AS count
         FROM stock_movements
        WHERE reverses_movement_id IN ($1::bigint, $2::bigint)`,
      [salesMovementId, purchaseIn.id],
    );
    expect(requireRow(reversals.rows, 'reversal count').count).toBe(0);
    const balances = await db.query<BatchBalanceRow>(
      `SELECT id, remaining_qty
         FROM inventory_batches
        WHERE id IN ($1, $2)`,
      [inbound.batchId, purchaseIn.batchId],
    );
    expect(balances.rows).toHaveLength(2);
    expect(balances.rows).toEqual(
      expect.arrayContaining([
        { id: inbound.batchId, remaining_qty: '6.000000' },
        { id: purchaseIn.batchId, remaining_qty: '2.000000' },
      ]),
    );
  });

  it('adjusts batch stock with a matching audit request and rejects invalid adjustments', async () => {
    const inbound = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '2.5',
      batchNumber: 'BATCH-ADJ',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    const increase = await inventoryService.adjustStock({
      warehouseId,
      itemId: item.itemId,
      batchId: inbound.batchId,
      quantity: '3',
      movementType: 'ADJUSTMENT_IN',
      reason: 'Count correction',
      createdBy: actor.userId,
    });
    expect(increase).toMatchObject({
      movementType: 'ADJUSTMENT_IN',
      refType: 'STOCK_ADJUSTMENT',
      qtyChange: '3.000000',
      balanceAfter: '13.000000',
      createdBy: actor.userId,
    });

    const audit = await db.query<QueryResultRow>(
      `SELECT action, user_id, entity_type, new_values
         FROM audit_logs
        WHERE entity_id = $1 AND entity_type = 'stock_adjustment'`,
      [increase.refId],
    );
    expect(requireRow(audit.rows, 'stock adjustment audit')).toMatchObject({
      action: 'STOCK_ADJUSTMENT',
      user_id: actor.userId,
      entity_type: 'stock_adjustment',
    });

    const decrease = await inventoryService.adjustStock({
      warehouseId,
      itemId: item.itemId,
      batchId: inbound.batchId,
      quantity: '5',
      movementType: 'ADJUSTMENT_OUT',
      reason: 'Damage',
      createdBy: actor.userId,
    });
    expect(decrease).toMatchObject({
      movementType: 'ADJUSTMENT_OUT',
      refType: 'STOCK_ADJUSTMENT',
      qtyChange: '-5.000000',
      balanceAfter: '8.000000',
    });

    await expect(
      inventoryService.adjustStock({
        warehouseId,
        itemId: item.itemId,
        batchId: inbound.batchId,
        quantity: '100',
        movementType: 'ADJUSTMENT_OUT',
        reason: 'Too much damage',
        createdBy: actor.userId,
      }),
    ).rejects.toBeInstanceOf(InsufficientStockException);

    await expect(
      inventoryService.adjustStock({
        warehouseId,
        itemId: item.itemId,
        batchId: inbound.batchId,
        quantity: '1',
        movementType: 'ADJUSTMENT_IN',
        reason: '   ',
        createdBy: actor.userId,
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const balance = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [inbound.batchId],
    );
    expect(requireRow(balance.rows, 'adjusted batch').remaining_qty).toBe('8.000000');
  });

  it('rejects a reversal that would drive batch stock negative without ledger changes', async () => {
    const inbound = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '2.5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });
    const invoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
    });
    await inventoryService.issueStockFefo({
      warehouseId,
      itemId: item.itemId,
      quantity: '8',
      movementType: 'SALES_OUT',
      refId: invoiceId,
      createdBy: actor.userId,
    });

    await expect(
      inventoryService.reverseMovement(inbound.id, { createdBy: actor.userId }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const balance = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [inbound.batchId],
    );
    expect(requireRow(balance.rows, 'batch').remaining_qty).toBe('2.000000');

    const reversals = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE reverses_movement_id = $1::bigint',
      [inbound.id],
    );
    expect(requireRow(reversals.rows, 'reversal count').count).toBe(0);
  });
});
