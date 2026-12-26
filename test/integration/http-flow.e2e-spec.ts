import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Controller, Get } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import { ApiResponseFactory, type ApiResponse } from '../../src/common/http/api-response';
import { RequirePermission } from '../../src/common/auth/auth.decorators';
import { PERMISSIONS } from '../../src/common/auth/permissions';
import { DatabaseService } from '../../src/database/database.service';
import type {
  CategoryRecord,
  ItemRecord,
  UomRecord,
} from '../../src/modules/catalog/catalog.types';
import type { WarehouseRecord } from '../../src/modules/inventory/inventory.types';
import type { PurchaseInvoiceWithLines } from '../../src/modules/procurement/procurement.types';
import type { SalesInvoiceWithLines } from '../../src/modules/sales/sales.types';
import type {
  FinancialAccountRecord,
  PaymentAllocationRecord,
  PaymentRecord,
} from '../../src/modules/treasury/treasury.types';
import {
  requireRow,
  seedActor,
  seedCategory,
  seedItem,
  seedParty,
  seedUom,
  seedWarehouse,
  type SeededActor,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp, signTestJwt } from '../db/test-app';

interface IdRow extends QueryResultRow {
  id: string;
}

interface CountRow extends QueryResultRow {
  count: number;
}

interface BalanceRow extends QueryResultRow {
  current_balance: string;
}

interface RemainingRow extends QueryResultRow {
  remaining_qty: string;
}

interface PaidRow extends QueryResultRow {
  paid_amount: string;
}

function apiResponse<T>(response: { body: unknown }): ApiResponse<T> {
  return response.body as ApiResponse<T>;
}

function apiData<T>(response: { body: unknown }): T {
  const body = apiResponse<T>(response);
  if (body.data === null) {
    throw new Error('Expected API response with data');
  }
  return body.data;
}

@Controller('integration-probe')
class IntegrationProbeController {
  @Get('admin')
  @RequirePermission(PERMISSIONS.AUTH_USERS_MANAGE)
  admin(): ApiResponse<{ ok: boolean }> {
    return ApiResponseFactory.success({ ok: true });
  }
}

describe('HTTP flows (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let actor: SeededActor;
  let supplierId: string;
  let customerId: string;
  let seededWarehouseId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp([IntegrationProbeController]);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    supplierId = await seedParty(db, { code: 'SUP1', type: 'SUPPLIER' });
    customerId = await seedParty(db, { code: 'CUS1', type: 'CUSTOMER' });
    seededWarehouseId = await seedWarehouse(db, { code: 'SEED-WH' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function server(): Server {
    return app.getHttpServer() as Server;
  }

  it('serves health publicly and enforces default-deny auth, roles, and JWT auth', async () => {
    const health = await request(server()).get('/api/v1/health').expect(200);
    expect(health.body).toMatchObject({
      success: true,
      data: { status: 'ok', service: 'atara-erp' },
      error: null,
    });
    const healthBody = apiResponse<{ status: string; service: string }>(health);
    expect(typeof healthBody.meta.timestamp).toBe('string');

    const missingAuth = await request(server()).get(`/api/v1/catalog/items/${randomUUID()}`);
    expect(missingAuth.status).toBe(401);

    const invalidJwt = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', 'Bearer not-a-valid-token');
    expect(invalidJwt.status).toBe(401);

    const cashier = await seedActor(db, { roleCode: 'cashier', username: 'flow-cashier' });
    const wrongRoleDev = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('x-actor-id', cashier.userId);
    expect(wrongRoleDev.status).toBe(403);

    const adminDev = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('x-actor-id', actor.userId)
      .expect(200);
    expect(adminDev.body).toMatchObject({
      success: true,
      data: { ok: true },
      error: null,
    });

    const jwt = signTestJwt({ sub: actor.userId });
    const adminJwt = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${jwt}`)
      .expect(200);
    expect(adminJwt.body).toMatchObject({ success: true, data: { ok: true } });

    const cashierJwt = signTestJwt({ sub: cashier.userId });
    const forbiddenJwt = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${cashierJwt}`);
    expect(forbiddenJwt.status).toBe(403);
  });

  it('rejects expired, missing-claim, wrong-issuer, wrong-audience, and inactive-user tokens', async () => {
    const expired = signTestJwt({
      sub: actor.userId,
      exp: Math.floor(Date.now() / 1000) - 1,
    });
    const expiredResponse = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${expired}`);
    expect(expiredResponse.status).toBe(401);

    const missingExp = signTestJwt({ sub: actor.userId, exp: undefined });
    const missingExpResponse = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${missingExp}`);
    expect(missingExpResponse.status).toBe(401);

    const wrongIssuer = signTestJwt({ sub: actor.userId, iss: 'other-issuer' });
    const wrongIssuerResponse = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${wrongIssuer}`);
    expect(wrongIssuerResponse.status).toBe(401);

    const wrongAudience = signTestJwt({
      sub: actor.userId,
      aud: 'other-audience',
    });
    const wrongAudienceResponse = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${wrongAudience}`);
    expect(wrongAudienceResponse.status).toBe(401);

    const inactive = await seedActor(db, {
      roleCode: 'admin',
      username: 'inactive-admin',
      isActive: false,
    });
    const inactiveJwt = signTestJwt({ sub: inactive.userId });
    const inactiveResponse = await request(server())
      .get('/api/v1/integration-probe/admin')
      .set('authorization', `Bearer ${inactiveJwt}`);
    expect(inactiveResponse.status).toBe(403);

    const inactiveWrite = await request(server())
      .post('/api/v1/catalog/categories')
      .set({ 'x-actor-id': inactive.userId })
      .send({ code: 'INACTIVE-CAT', nameAr: 'Inactive Category' });
    expect(inactiveWrite.status).toBe(403);

    const inactiveCategories = await db.query<CountRow>(
      `SELECT count(*)::int AS count FROM categories WHERE code = 'INACTIVE-CAT'`,
    );
    expect(requireRow(inactiveCategories.rows, 'inactive category count').count).toBe(0);
  });

  it('forbids unauthorized posting, stock adjustment, and movement reversal', async () => {
    const adminAuth = { 'x-actor-id': actor.userId };
    const cashier = await seedActor(db, { roleCode: 'cashier', username: 'authz-cashier' });
    const cashierAuth = { 'x-actor-id': cashier.userId };

    const categoryId = await seedCategory(db, { code: 'AUTHZ-CAT' });
    const uomId = await seedUom(db, { code: 'AUTHZ-UOM' });
    const seededItem = await seedItem(db, {
      categoryId,
      baseUomId: uomId,
      sku: 'AUTHZ-SKU',
    });

    const purchaseInvoice = await request(server())
      .post('/api/v1/procurement/purchase-invoices')
      .set(adminAuth)
      .set('idempotency-key', 'authz-purchase-create')
      .send({
        supplierId,
        warehouseId: seededWarehouseId,
        invoiceDate: '2026-02-01',
        lines: [
          {
            itemId: seededItem.itemId,
            itemUomId: seededItem.baseItemUomId,
            enteredQty: '2',
            unitPrice: '10',
          },
        ],
      })
      .expect(201);
    const purchaseInvoiceId = apiData<PurchaseInvoiceWithLines>(purchaseInvoice).invoice.id;

    const postedPurchase = await request(server())
      .post(`/api/v1/procurement/purchase-invoices/${purchaseInvoiceId}/post`)
      .set(adminAuth)
      .set('idempotency-key', 'authz-purchase-post')
      .expect(201);
    const batchId = apiData<PurchaseInvoiceWithLines>(postedPurchase).lines[0]?.batchId;
    expect(batchId).toBeTruthy();

    const movement = await db.query<IdRow>(
      `SELECT id
         FROM stock_movements
        WHERE item_id = $1
        ORDER BY id
        LIMIT 1`,
      [seededItem.itemId],
    );
    const movementId = requireRow(movement.rows, 'stock movement').id;
    const movementCountBefore = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements',
    );

    const unauthorizedReversal = await request(server())
      .post(`/api/v1/inventory/movements/${movementId}/reversal`)
      .set(cashierAuth)
      .set('idempotency-key', 'authz-cashier-reversal')
      .send({ createdBy: cashier.userId });
    expect(unauthorizedReversal.status).toBe(403);

    const unauthorizedAdjustment = await request(server())
      .post('/api/v1/inventory/stock/adjustments')
      .set(cashierAuth)
      .set('idempotency-key', 'authz-cashier-adjustment')
      .send({
        warehouseId: seededWarehouseId,
        itemId: seededItem.itemId,
        batchId,
        movementType: 'ADJUSTMENT_IN',
        quantity: '1',
        reason: 'unauthorized adjustment',
        createdBy: cashier.userId,
      });
    expect(unauthorizedAdjustment.status).toBe(403);

    const salesInvoice = await request(server())
      .post('/api/v1/sales/invoices')
      .set(adminAuth)
      .set('idempotency-key', 'authz-sales-create')
      .send({
        customerId,
        warehouseId: seededWarehouseId,
        saleChannel: 'RETAIL',
        invoiceDate: '2026-02-02',
        lines: [
          {
            itemId: seededItem.itemId,
            itemUomId: seededItem.baseItemUomId,
            enteredQty: '1',
            unitSellPrice: '15',
          },
        ],
      })
      .expect(201);
    const salesInvoiceId = apiData<SalesInvoiceWithLines>(salesInvoice).invoice.id;

    const unauthorizedPosting = await request(server())
      .post(`/api/v1/sales/invoices/${salesInvoiceId}/post`)
      .set(cashierAuth)
      .set('idempotency-key', 'authz-cashier-post')
      .send({});
    expect(unauthorizedPosting.status).toBe(403);

    const salesStatus = await db.query<{ status: string } & QueryResultRow>(
      'SELECT status FROM sales_invoices WHERE id = $1',
      [salesInvoiceId],
    );
    expect(requireRow(salesStatus.rows, 'sales invoice status').status).toBe('DRAFT');

    const movementCountAfter = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements',
    );
    expect(requireRow(movementCountAfter.rows, 'movement count').count).toBe(
      requireRow(movementCountBefore.rows, 'movement count before').count,
    );

    const batch = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [batchId],
    );
    expect(requireRow(batch.rows, 'purchase batch').remaining_qty).toBe('2.000000');
  });

  it('maps domain errors to the standard error envelope with correct statuses', async () => {
    const auth = { 'x-actor-id': actor.userId };
    const missingItemId = randomUUID();

    const notFound = await request(server())
      .get(`/api/v1/catalog/items/${missingItemId}`)
      .set(auth);
    expect(notFound.status).toBe(404);
    expect(notFound.body).toMatchObject({
      success: false,
      data: null,
      error: {
        code: 'ENTITY_NOT_FOUND',
        details: { resource: 'Item', id: missingItemId },
      },
    });
    expect(typeof apiResponse<unknown>(notFound).meta.timestamp).toBe('string');

    const created = await request(server())
      .post('/api/v1/catalog/categories')
      .set(auth)
      .set('idempotency-key', 'flow-dup-category-1')
      .send({ code: 'DUP-CAT', nameAr: 'Duplicate Category' })
      .expect(201);
    expect(created.body).toMatchObject({
      success: true,
      data: { code: 'DUP-CAT', nameAr: 'Duplicate Category' },
      error: null,
    });

    const duplicate = await request(server())
      .post('/api/v1/catalog/categories')
      .set(auth)
      .set('idempotency-key', 'flow-dup-category-2')
      .send({ code: 'DUP-CAT', nameAr: 'Duplicate Category' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({
      success: false,
      data: null,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const invalidDomain = await request(server())
      .post('/api/v1/procurement/purchase-invoices')
      .set(auth)
      .set('idempotency-key', 'flow-invalid-landed-cost')
      .send({
        supplierId,
        warehouseId: seededWarehouseId,
        invoiceDate: '2026-01-10',
        landedCostExtra: '10',
        landedCostMethod: 'BY_WEIGHT',
        createdBy: actor.userId,
        lines: [
          {
            itemId: randomUUID(),
            itemUomId: randomUUID(),
            enteredQty: '1',
            unitPrice: '10',
          },
        ],
      });
    expect(invalidDomain.status).toBe(422);
    expect(invalidDomain.body).toMatchObject({
      success: false,
      data: null,
      error: { code: 'DOMAIN_VALIDATION_ERROR' },
    });
  });

  it('runs the catalog, purchasing, sales, and treasury flow over HTTP', async () => {
    const auth = { 'x-actor-id': actor.userId };
    const impostor = await seedActor(db, { roleCode: 'cashier', username: 'impostor' });

    const category = await request(server())
      .post('/api/v1/catalog/categories')
      .set(auth)
      .set('idempotency-key', 'http-flow-category-create')
      .send({ code: 'FLOW-CAT', nameAr: 'Flow Category' })
      .expect(201);
    const categoryId = apiData<CategoryRecord>(category).id;

    const uom = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(auth)
      .set('idempotency-key', 'http-flow-uom-create')
      .send({ code: 'PCS', nameAr: 'Piece', dimension: 'COUNT' })
      .expect(201);
    const uomId = apiData<UomRecord>(uom).id;

    const item = await request(server())
      .post('/api/v1/catalog/items')
      .set(auth)
      .set('idempotency-key', 'http-flow-item-create')
      .send({
        categoryId,
        baseUomId: uomId,
        sku: 'FLOW-SKU',
        nameAr: 'Flow Item',
        itemType: 'STOCKED',
      })
      .expect(201);
    const itemId = apiData<ItemRecord>(item).id;
    expect(item.body).toMatchObject({
      success: true,
      data: { sku: 'FLOW-SKU', baseUomId: uomId, itemType: 'STOCKED' },
      error: null,
    });

    const fetchedItem = await request(server())
      .get(`/api/v1/catalog/items/${itemId}`)
      .set(auth)
      .expect(200);
    expect(apiData<ItemRecord>(fetchedItem).id).toBe(itemId);

    const baseItemUom = await db.query<IdRow>(
      'SELECT id FROM item_uoms WHERE item_id = $1 AND is_base = true',
      [itemId],
    );
    const baseItemUomId = requireRow(baseItemUom.rows, 'base item uom').id;

    const warehouse = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(auth)
      .set('idempotency-key', 'flow-warehouse-create')
      .send({ code: 'FLOW-WH', nameAr: 'Flow Warehouse' })
      .expect(201);
    const warehouseId = apiData<WarehouseRecord>(warehouse).id;

    const account = await request(server())
      .post('/api/v1/treasury/accounts')
      .set(auth)
      .set('idempotency-key', 'flow-account-create')
      .send({ code: 'FLOW-CASH', nameAr: 'Flow Cash', type: 'CASH' })
      .expect(201);
    const accountData = apiData<FinancialAccountRecord>(account);
    const accountId = accountData.id;
    expect(accountData).toMatchObject({ code: 'FLOW-CASH', currentBalance: '0.0000' });

    const purchaseInvoice = await request(server())
      .post('/api/v1/procurement/purchase-invoices')
      .set(auth)
      .set('idempotency-key', 'flow-purchase-create')
      .send({
        supplierId,
        warehouseId,
        invoiceDate: '2026-01-10',
        createdBy: impostor.userId,
        lines: [
          {
            itemId,
            itemUomId: baseItemUomId,
            enteredQty: '2',
            unitPrice: '10',
          },
        ],
      });
    expect(purchaseInvoice.status).toBe(201);
    expect(purchaseInvoice.body).toMatchObject({
      success: true,
      data: {
        invoice: { status: 'DRAFT', totalAmount: '20.0000', createdBy: actor.userId },
        lines: [{ baseQty: '2.000000', effectiveBaseCost: '10.000000' }],
      },
      error: null,
    });
    const purchaseInvoiceId = apiData<PurchaseInvoiceWithLines>(purchaseInvoice).invoice.id;

    const postedPurchase = await request(server())
      .post(`/api/v1/procurement/purchase-invoices/${purchaseInvoiceId}/post`)
      .set(auth)
      .set('idempotency-key', 'flow-purchase-post')
      .expect(201);
    const postedPurchaseData = apiData<PurchaseInvoiceWithLines>(postedPurchase);
    expect(postedPurchaseData.invoice).toMatchObject({
      id: purchaseInvoiceId,
      status: 'POSTED',
    });
    expect(postedPurchaseData.lines).toHaveLength(1);
    const purchaseBatchId = postedPurchaseData.lines[0]?.batchId;
    expect(purchaseBatchId).not.toBeNull();

    const purchaseBatch = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [purchaseBatchId],
    );
    expect(requireRow(purchaseBatch.rows, 'purchase batch').remaining_qty).toBe('2.000000');
    const supplierBalance = await db.query<BalanceRow>(
      'SELECT current_balance FROM parties WHERE id = $1',
      [supplierId],
    );
    expect(requireRow(supplierBalance.rows, 'supplier balance').current_balance).toBe('-20.0000');

    const salesInvoice = await request(server())
      .post('/api/v1/sales/invoices')
      .set(auth)
      .set('idempotency-key', 'flow-sales-create')
      .send({
        customerId,
        warehouseId,
        saleChannel: 'RETAIL',
        invoiceDate: '2026-01-20',
        lines: [
          {
            itemId,
            itemUomId: baseItemUomId,
            enteredQty: '1',
            unitSellPrice: '15',
          },
        ],
      });
    expect(salesInvoice.status).toBe(201);
    expect(salesInvoice.body).toMatchObject({
      success: true,
      data: {
        invoice: { status: 'DRAFT', totalAmount: '15.0000', createdBy: actor.userId },
        lines: [{ baseQty: '1.000000', lineTotal: '15.0000' }],
      },
      error: null,
    });
    const salesInvoiceId = apiData<SalesInvoiceWithLines>(salesInvoice).invoice.id;

    const postedSales = await request(server())
      .post(`/api/v1/sales/invoices/${salesInvoiceId}/post`)
      .set(auth)
      .set('idempotency-key', 'flow-sales-post')
      .expect(201);
    expect(postedSales.body).toMatchObject({
      success: true,
      data: {
        invoice: { id: salesInvoiceId, status: 'POSTED', totalCogs: '10.0000' },
        itemBatches: [
          {
            batchId: purchaseBatchId,
            deductedBaseQty: '1.000000',
            unitCostPrice: '10.000000',
            lineCogs: '10.0000',
          },
        ],
      },
    });

    const customerBalanceAfterSale = await db.query<BalanceRow>(
      'SELECT current_balance FROM parties WHERE id = $1',
      [customerId],
    );
    expect(requireRow(customerBalanceAfterSale.rows, 'customer balance').current_balance).toBe(
      '15.0000',
    );
    const remainingBatch = await db.query<RemainingRow>(
      'SELECT remaining_qty FROM inventory_batches WHERE id = $1',
      [purchaseBatchId],
    );
    expect(requireRow(remainingBatch.rows, 'remaining batch').remaining_qty).toBe('1.000000');

    const payment = await request(server())
      .post('/api/v1/treasury/payments')
      .set(auth)
      .set('idempotency-key', 'flow-payment-create')
      .send({
        direction: 'IN',
        partyId: customerId,
        accountId,
        amount: '15',
        paymentDate: '2026-01-25',
        createdBy: actor.userId,
      })
      .expect(201);
    const paymentData = apiData<PaymentRecord>(payment);
    const paymentId = paymentData.id;
    expect(paymentData).toMatchObject({ status: 'DRAFT', amount: '15.0000' });

    const allocation = await request(server())
      .post(`/api/v1/treasury/payments/${paymentId}/allocations`)
      .set(auth)
      .set('idempotency-key', 'flow-payment-allocate')
      .send({ invoiceType: 'SALES', invoiceId: salesInvoiceId, allocatedAmount: '15' })
      .expect(201);
    expect(apiData<PaymentAllocationRecord>(allocation)).toMatchObject({
      paymentId,
      invoiceType: 'SALES',
      invoiceId: salesInvoiceId,
      allocatedAmount: '15.0000',
    });

    const salesPaid = await db.query<PaidRow>(
      'SELECT paid_amount FROM sales_invoices WHERE id = $1',
      [salesInvoiceId],
    );
    expect(requireRow(salesPaid.rows, 'sales invoice paid').paid_amount).toBe('15.0000');

    const postedPayment = await request(server())
      .post(`/api/v1/treasury/payments/${paymentId}/post`)
      .set(auth)
      .set('idempotency-key', 'flow-payment-post')
      .expect(201);
    expect(postedPayment.body).toMatchObject({
      success: true,
      data: {
        payment: { id: paymentId, status: 'POSTED' },
        treasuryTransaction: {
          accountId,
          txnType: 'CASH_IN',
          amountSigned: '15.0000',
          balanceAfter: '15.0000',
          refType: 'PAYMENT',
          refId: paymentId,
        },
      },
    });

    const customerBalanceAfterPayment = await db.query<BalanceRow>(
      'SELECT current_balance FROM parties WHERE id = $1',
      [customerId],
    );
    expect(requireRow(customerBalanceAfterPayment.rows, 'customer balance').current_balance).toBe(
      '0.0000',
    );
    const accountAfterPayment = await db.query<BalanceRow>(
      'SELECT current_balance FROM financial_accounts WHERE id = $1',
      [accountId],
    );
    expect(requireRow(accountAfterPayment.rows, 'account balance').current_balance).toBe('15.0000');

    const replay = await request(server())
      .post(`/api/v1/treasury/payments/${paymentId}/post`)
      .set(auth)
      .set('idempotency-key', 'flow-payment-post')
      .expect(201);
    expect(replay.body).toEqual(postedPayment.body);

    const audits = await db.query<{ action: string; user_id: string } & QueryResultRow>(
      `SELECT action, user_id
         FROM audit_logs
        WHERE action IN (
          'PURCHASE_INVOICE_CREATED',
          'PURCHASE_INVOICE_POSTED',
          'SALES_INVOICE_CREATED',
          'SALES_INVOICE_POSTED',
          'STOCK_MOVEMENT_CREATED',
          'PAYMENT_CREATED',
          'PAYMENT_ALLOCATED',
          'PAYMENT_POSTED'
        )
        ORDER BY action`,
    );
    const actions = new Set(audits.rows.map((row) => row.action));
    expect(actions).toEqual(
      new Set([
        'PURCHASE_INVOICE_CREATED',
        'PURCHASE_INVOICE_POSTED',
        'SALES_INVOICE_CREATED',
        'SALES_INVOICE_POSTED',
        'STOCK_MOVEMENT_CREATED',
        'PAYMENT_CREATED',
        'PAYMENT_ALLOCATED',
        'PAYMENT_POSTED',
      ]),
    );
    expect(audits.rows.every((row) => row.user_id === actor.userId)).toBe(true);
  });
});
