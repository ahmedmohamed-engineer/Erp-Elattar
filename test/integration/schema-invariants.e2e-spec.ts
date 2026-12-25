import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../src/database/database.service';
import { InventoryService } from '../../src/modules/inventory/services/inventory.service';
import { TreasuryService } from '../../src/modules/treasury/services/treasury.service';
import {
  requireRow,
  seedActor,
  seedCategory,
  seedItem,
  seedParty,
  seedPostedSalesInvoiceRef,
  seedUom,
  seedWarehouse,
  type SeededActor,
  type SeededItem,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface VersionRow extends QueryResultRow {
  version: string;
}

interface IdRow extends QueryResultRow {
  id: string;
}

describe('Schema invariants (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let inventoryService: InventoryService;
  let treasuryService: TreasuryService;
  let actor: SeededActor;
  let item: SeededItem;
  let warehouseId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    inventoryService = app.get(InventoryService);
    treasuryService = app.get(TreasuryService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    const categoryId = await seedCategory(db, { code: 'CAT1' });
    const uomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    item = await seedItem(db, { categoryId, baseUomId: uomId, sku: 'SKU1' });
    warehouseId = await seedWarehouse(db, { code: 'WH1' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  it('applies all migrations into schema_migrations', async () => {
    const result = await db.query<VersionRow>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );

    expect(result.rows.map((row) => row.version)).toEqual([
      '0001_enums',
      '0002_tables',
      '0003_indexes',
      '0004_functions',
      '0005_triggers',
      '0006_stock_movement_allocation_index',
      '0007_reversals_adjustments',
      '0008_sales_posting_integrity',
      '0009_opening_balances',
    ]);
  });

  it('requires sales allocations only for STOCKED lines at posting', async () => {
    const categoryId = await seedCategory(db, { code: 'CAT2' });
    const serviceItem = await seedItem(db, {
      categoryId,
      baseUomId: item.baseUomId,
      sku: 'SRV1',
      itemType: 'SERVICE',
    });
    const nonStockedItem = await seedItem(db, {
      categoryId,
      baseUomId: item.baseUomId,
      sku: 'NS1',
      itemType: 'NON_STOCKED',
    });

    const insertInvoice = async (totalAmount: string): Promise<string> => {
      const invoice = await db.query<IdRow>(
        `INSERT INTO sales_invoices
           (warehouse_id, sale_channel, invoice_date, total_amount, created_by)
         VALUES ($1, 'RETAIL', CURRENT_DATE, $2, $3)
         RETURNING id`,
        [warehouseId, totalAmount, actor.userId],
      );
      return requireRow(invoice.rows, 'draft sales invoice').id;
    };

    const stockedInvoiceId = await insertInvoice('10');
    const stockedLine = await db.query<IdRow>(
      `INSERT INTO sales_invoice_items
         (sales_invoice_id, item_id, item_uom_id, entered_qty, base_qty,
          unit_sell_price, line_total, line_no)
       VALUES ($1, $2, $3, '1', '1', '10', '10', 1)
       RETURNING id`,
      [stockedInvoiceId, item.itemId, item.baseItemUomId],
    );
    expect(stockedLine.rows).toHaveLength(1);
    await expect(
      db.query(
        `UPDATE sales_invoices
            SET status = 'POSTED', posted_at = now()
          WHERE id = $1`,
        [stockedInvoiceId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const nonStockedInvoiceId = await insertInvoice('15');
    await db.query(
      `INSERT INTO sales_invoice_items
         (sales_invoice_id, item_id, item_uom_id, entered_qty, base_qty,
          unit_sell_price, line_total, line_no)
       VALUES ($1, $2, $3, '1', '1', '10', '10', 1),
              ($1, $4, $5, '1', '1', '5', '5', 2)`,
      [
        nonStockedInvoiceId,
        serviceItem.itemId,
        serviceItem.baseItemUomId,
        nonStockedItem.itemId,
        nonStockedItem.baseItemUomId,
      ],
    );
    const posted = await db.query<QueryResultRow>(
      `UPDATE sales_invoices
          SET status = 'POSTED', posted_at = now()
        WHERE id = $1
        RETURNING status`,
      [nonStockedInvoiceId],
    );
    expect(requireRow(posted.rows, 'posted service invoice').status).toBe('POSTED');
  });

  it('rejects UPDATE and DELETE on stock_movements and treasury_transactions', async () => {
    const movement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '5.25',
      batchNumber: 'OPEN-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    await expect(
      db.query('UPDATE stock_movements SET qty_change = 1 WHERE id = $1::bigint', [movement.id]),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('DELETE FROM stock_movements WHERE id = $1::bigint', [movement.id]),
    ).rejects.toMatchObject({ code: '55000' });

    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '100',
      createdBy: actor.userId,
    });
    const posted = await treasuryService.postPayment(payment.id);

    await expect(
      db.query('UPDATE treasury_transactions SET amount_signed = 1 WHERE id = $1::bigint', [
        posted.treasuryTransaction.id,
      ]),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('DELETE FROM treasury_transactions WHERE id = $1::bigint', [
        posted.treasuryTransaction.id,
      ]),
    ).rejects.toMatchObject({ code: '55000' });
  });

  it('rejects mutation and deletion of posted documents and posted lines', async () => {
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      accountId: account.id,
      amount: '100',
      createdBy: actor.userId,
    });
    await treasuryService.postPayment(payment.id);

    await expect(
      db.query('UPDATE payments SET notes = $2 WHERE id = $1', [payment.id, 'changed']),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('DELETE FROM payments WHERE id = $1', [payment.id]),
    ).rejects.toMatchObject({ code: '55000' });

    const movement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    const invoice = await db.query<IdRow>(
      `INSERT INTO sales_invoices
         (warehouse_id, sale_channel, invoice_date, total_amount, created_by)
       VALUES ($1, 'RETAIL', CURRENT_DATE, 10, $2)
       RETURNING id`,
      [warehouseId, actor.userId],
    );
    const invoiceId = requireRow(invoice.rows, 'draft sales invoice').id;

    const line = await db.query<IdRow>(
      `INSERT INTO sales_invoice_items
         (sales_invoice_id, item_id, item_uom_id, entered_qty, base_qty,
          unit_sell_price, line_total, line_no)
       VALUES ($1, $2, $3, '1', '1', '10', '10', 1)
       RETURNING id`,
      [invoiceId, item.itemId, item.baseItemUomId],
    );
    const lineId = requireRow(line.rows, 'draft sales invoice line').id;

    await db.query(
      `INSERT INTO sales_invoice_item_batches
         (sales_invoice_item_id, batch_id, deducted_base_qty, unit_cost_price, line_cogs)
       VALUES ($1, $2, '1', '5', '5')`,
      [lineId, movement.batchId],
    );

    await db.query(
      `UPDATE sales_invoices
          SET status = 'POSTED', posted_at = now()
        WHERE id = $1`,
      [invoiceId],
    );

    await expect(
      db.query('UPDATE sales_invoices SET total_amount = 11 WHERE id = $1', [invoiceId]),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('UPDATE sales_invoice_items SET line_total = 11 WHERE id = $1', [lineId]),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('DELETE FROM sales_invoice_items WHERE id = $1', [lineId]),
    ).rejects.toMatchObject({ code: '55000' });
  });

  it('guards inventory batch business fields and balances directly', async () => {
    const movement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    await expect(
      db.query('UPDATE inventory_batches SET remaining_qty = remaining_qty + 1 WHERE id = $1', [
        movement.batchId,
      ]),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('UPDATE inventory_batches SET unit_cost = 6 WHERE id = $1', [movement.batchId]),
    ).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.query('DELETE FROM inventory_batches WHERE id = $1', [movement.batchId]),
    ).rejects.toMatchObject({ code: '55000' });

    const batch = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [movement.batchId],
    );
    expect(requireRow(batch.rows, 'batch').remaining_qty).toBe('10.000000');
  });

  it('enforces reversal rules and the single-reversal unique index in the database', async () => {
    const movement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '20',
      unitCost: '5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    const secondMovement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '5',
      unitCost: '6',
      batchNumber: 'BATCH-2',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    await expect(
      db.query(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, qty_change,
            cost_snapshot, balance_after, created_by, reverses_movement_id)
         VALUES ($1, $2, $3, 'REVERSAL_OUT', 'OPENING_BALANCE', -5, 5, 15, $4, $5::bigint)`,
        [warehouseId, item.itemId, secondMovement.batchId, actor.userId, movement.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      db.query(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, qty_change,
            cost_snapshot, balance_after, created_by, reverses_movement_id)
         VALUES ($1, $2, $3, 'REVERSAL_IN', 'OPENING_BALANCE', 5, 5, 25, $4, $5::bigint)`,
        [warehouseId, item.itemId, movement.batchId, actor.userId, movement.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await db.query(
      `INSERT INTO stock_movements
         (warehouse_id, item_id, batch_id, movement_type, ref_type, qty_change,
          cost_snapshot, balance_after, created_by, reverses_movement_id)
       VALUES ($1, $2, $3, 'REVERSAL_OUT', 'OPENING_BALANCE', -20, 5, 0, $4, $5::bigint)`,
      [warehouseId, item.itemId, movement.batchId, actor.userId, movement.id],
    );

    await db.query(
      `INSERT INTO stock_movements
         (warehouse_id, item_id, batch_id, movement_type, ref_type, qty_change,
          cost_snapshot, balance_after, created_by)
       VALUES ($1, $2, $3, 'OPENING_BALANCE', 'OPENING_BALANCE', 20, 5, 20, $4)`,
      [warehouseId, item.itemId, movement.batchId, actor.userId],
    );

    await expect(
      db.query(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, qty_change,
            cost_snapshot, balance_after, created_by, reverses_movement_id)
         VALUES ($1, $2, $3, 'REVERSAL_OUT', 'OPENING_BALANCE', -20, 5, 0, $4, $5::bigint)`,
        [warehouseId, item.itemId, movement.batchId, actor.userId, movement.id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('enforces the minimum valid UoM configuration and deferred base-row guarantee', async () => {
    const massUomId = await seedUom(db, { code: 'KG', dimension: 'MASS' });

    await expect(
      db.query(
        `INSERT INTO item_uoms (item_id, uom_id, conversion_factor, is_base)
         VALUES ($1, $2, '1', false)`,
        [item.itemId, massUomId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      db.query('UPDATE item_uoms SET conversion_factor = 2 WHERE id = $1', [item.baseItemUomId]),
    ).rejects.toMatchObject({ code: '23514' });

    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO items (category_id, base_uom_id, sku, name_ar, item_type)
         SELECT category_id, base_uom_id, 'SKU-NO-BASE-UOM', 'No base', 'STOCKED'
           FROM items
          WHERE id = $1`,
        [item.itemId],
      );
      await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('rejects deferred ledger references that are unreserved or unposted', async () => {
    const movement = await inventoryService.recordInbound({
      warehouseId,
      itemId: item.itemId,
      quantity: '10',
      unitCost: '5',
      batchNumber: 'BATCH-1',
      movementType: 'OPENING_BALANCE',
      createdBy: actor.userId,
    });

    await expect(
      db.query(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
            qty_change, cost_snapshot, balance_after, created_by)
         VALUES ($1, $2, $3, 'ADJUSTMENT_IN', 'STOCK_ADJUSTMENT',
                 '00000000-0000-4000-8000-000000000001', 1, 5, 11, $4)`,
        [warehouseId, item.itemId, movement.batchId, actor.userId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const batch = await db.query<QueryResultRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [movement.batchId],
    );
    expect(requireRow(batch.rows, 'batch').remaining_qty).toBe('10.000000');

    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });

    await expect(
      db.query(
        `INSERT INTO treasury_transactions
           (account_id, txn_type, amount_signed, balance_after, ref_type, ref_id, created_by)
         VALUES ($1, 'CASH_OUT', -1, 0, 'ACCOUNT_TRANSFER',
                 '00000000-0000-4000-8000-000000000002', $2)`,
        [account.id, actor.userId],
      ),
    ).rejects.toMatchObject({ code: '0A000' });

    const accountRow = await db.query<QueryResultRow>(
      'SELECT current_balance FROM financial_accounts WHERE id = $1',
      [account.id],
    );
    expect(requireRow(accountRow.rows, 'account').current_balance).toBe('0.0000');

    const supplierId = await seedParty(db, { code: 'SUP1', type: 'SUPPLIER' });
    const draftInvoice = await db.query<IdRow>(
      `INSERT INTO purchase_invoices
         (supplier_id, warehouse_id, invoice_date, total_amount, created_by)
       VALUES ($1, $2, CURRENT_DATE, 10, $3)
       RETURNING id`,
      [supplierId, warehouseId, actor.userId],
    );

    await expect(
      db.query(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
            qty_change, cost_snapshot, balance_after, created_by)
         VALUES ($1, $2, $3, 'PURCHASE_IN', 'PURCHASE_INVOICE', $4, 1, 5, 11, $5)`,
        [
          warehouseId,
          item.itemId,
          movement.batchId,
          requireRow(draftInvoice.rows, 'draft purchase invoice').id,
          actor.userId,
        ],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects payment allocations whose deferred total exceeds the payment amount', async () => {
    const customerId = await seedParty(db, { code: 'CUS1', type: 'CUSTOMER' });
    const invoiceId = await seedPostedSalesInvoiceRef(db, {
      warehouseId,
      createdBy: actor.userId,
      customerId,
      totalAmount: '100.0000',
    });
    const account = await treasuryService.createFinancialAccount({
      code: 'CASH1',
      nameAr: 'Cash',
      type: 'CASH',
    });
    const payment = await treasuryService.createPayment({
      direction: 'IN',
      partyId: customerId,
      accountId: account.id,
      amount: '50',
      createdBy: actor.userId,
    });

    await expect(
      db.query(
        `INSERT INTO payment_allocations (payment_id, invoice_type, invoice_id, allocated_amount)
         VALUES ($1, 'SALES', $2, '60')`,
        [payment.id, invoiceId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const allocations = await db.query<QueryResultRow>(
      'SELECT count(*)::int AS count FROM payment_allocations WHERE payment_id = $1',
      [payment.id],
    );
    expect(requireRow(allocations.rows, 'allocation count').count).toBe(0);
  });
});
