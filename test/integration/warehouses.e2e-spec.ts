import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import { DomainValidationException } from '../../src/common/exceptions/domain-exceptions';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import type {
  InventoryBatchRecord,
  StockMovementRecord,
  WarehouseRecord,
} from '../../src/modules/inventory/inventory.types';
import { InventoryService } from '../../src/modules/inventory/services/inventory.service';
import {
  requireRow,
  seedActor,
  seedCategory,
  seedItem,
  seedOpeningStock,
  seedUom,
  type SeededActor,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface StockSnapshotRow extends QueryResultRow {
  id: string;
  warehouse_id: string;
  batch_id: string;
  qty_change: string;
  balance_after: string;
}

interface BatchSnapshotRow extends QueryResultRow {
  id: string;
  warehouse_id: string;
  remaining_qty: string;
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

describe('Warehouses master data (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let inventoryService: InventoryService;
  let admin: SeededActor;
  let keeper: SeededActor;
  let cashier: SeededActor;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    inventoryService = app.get(InventoryService);
  });

  beforeEach(async () => {
    await db.reset();
    admin = await seedActor(db, { username: 'admin', roleCode: 'admin' });
    keeper = await seedActor(db, { username: 'keeper', roleCode: 'warehouse' });
    cashier = await seedActor(db, { username: 'cashier', roleCode: 'cashier' });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function server(): Server {
    return app.getHttpServer() as Server;
  }

  function adminHeaders(key?: string): Record<string, string> {
    return {
      'x-actor-id': admin.userId,
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    };
  }

  function keeperHeaders(key?: string): Record<string, string> {
    return {
      'x-actor-id': keeper.userId,
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    };
  }

  function cashierHeaders(key?: string): Record<string, string> {
    return {
      'x-actor-id': cashier.userId,
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    };
  }

  function warehousePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      code: 'wh-1',
      nameAr: '  المستودع الرئيسي  ',
      nameEn: ' Main Warehouse ',
      ...overrides,
    };
  }

  it('creates idempotently, reads, updates metadata, soft-deactivates, and preserves stock ledger boundaries', async () => {
    await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders())
      .send(warehousePayload())
      .expect(400);

    await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(keeperHeaders('keeper-create-1'))
      .send(warehousePayload())
      .expect(403);

    await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(cashierHeaders('cashier-create-1'))
      .send(warehousePayload())
      .expect(403);

    const createdResponse = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders('create-1'))
      .send(warehousePayload())
      .expect(201);
    const created = apiData<WarehouseRecord>(createdResponse);
    expect(created).toMatchObject({
      code: 'WH-1',
      nameAr: 'المستودع الرئيسي',
      nameEn: 'Main Warehouse',
      isActive: true,
    });

    const replayResponse = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders('create-1'))
      .send(warehousePayload())
      .expect(201);
    expect(apiData<WarehouseRecord>(replayResponse).id).toBe(created.id);

    const warehouseCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM warehouses WHERE code = $1',
      ['WH-1'],
    );
    expect(requireRow(warehouseCount.rows, 'warehouse count').count).toBe(1);

    const duplicateCode = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders('create-2'))
      .send(warehousePayload({ code: 'wh-1', nameAr: 'Other Name', nameEn: 'Other EN' }))
      .expect(409);
    expect(duplicateCode.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameAr = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders('create-3'))
      .send(
        warehousePayload({
          code: 'WH-2',
          nameAr: '  المستودع الرئيسي  ',
          nameEn: 'Another EN',
        }),
      )
      .expect(409);
    expect(duplicateNameAr.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameEn = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders('create-4'))
      .send(
        warehousePayload({
          code: 'WH-3',
          nameAr: 'اسم آخر',
          nameEn: 'main warehouse',
        }),
      )
      .expect(409);
    expect(duplicateNameEn.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const fetched = await request(server())
      .get(`/api/v1/inventory/warehouses/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord>(fetched)).toMatchObject({ id: created.id, code: 'WH-1' });

    await request(server())
      .get(`/api/v1/inventory/warehouses/${randomUUID()}`)
      .set(adminHeaders())
      .expect(404);
    await request(server()).get(`/api/v1/inventory/warehouses/${created.id}`).expect(401);
    await request(server())
      .get('/api/v1/inventory/warehouses/not-a-uuid')
      .set(adminHeaders())
      .expect(400);

    const categoryId = await seedCategory(db, { code: 'CAT-WH' });
    const uomId = await seedUom(db, { code: 'PCS-WH', dimension: 'COUNT' });
    const item = await seedItem(db, { categoryId, baseUomId: uomId, sku: 'WH-ITEM-1' });
    const stock = await seedOpeningStock(db, {
      warehouseId: created.id,
      itemId: item.itemId,
      quantity: '5',
      unitCost: '10',
      batchNumber: 'WH-BATCH-1',
      createdBy: admin.userId,
    });

    const movementsBefore = await db.query<StockSnapshotRow>(
      `SELECT id::text AS id, warehouse_id, batch_id, qty_change::text, balance_after::text
         FROM stock_movements
        WHERE warehouse_id = $1
        ORDER BY id`,
      [created.id],
    );
    const batchesBefore = await db.query<BatchSnapshotRow>(
      `SELECT id, warehouse_id, remaining_qty::text
         FROM inventory_batches
        WHERE warehouse_id = $1
        ORDER BY id`,
      [created.id],
    );
    expect(movementsBefore.rows).toHaveLength(1);
    expect(requireRow(movementsBefore.rows, 'movement').id).toBe(stock.id);

    await request(server())
      .patch(`/api/v1/inventory/warehouses/${created.id}`)
      .set(keeperHeaders())
      .send({ nameAr: 'Forbidden Update' })
      .expect(403);

    await request(server())
      .patch(`/api/v1/inventory/warehouses/${created.id}`)
      .set(cashierHeaders())
      .send({ nameAr: 'Forbidden Update' })
      .expect(403);

    const updatedResponse = await request(server())
      .patch(`/api/v1/inventory/warehouses/${created.id}`)
      .set(adminHeaders())
      .send({
        code: 'wh-1b',
        nameAr: ' Updated Warehouse ',
        nameEn: null,
        isActive: false,
      })
      .expect(200);
    expect(apiData<WarehouseRecord>(updatedResponse)).toMatchObject({
      id: created.id,
      code: 'WH-1B',
      nameAr: 'Updated Warehouse',
      nameEn: null,
      isActive: false,
    });

    const movementsAfter = await db.query<StockSnapshotRow>(
      `SELECT id::text AS id, warehouse_id, batch_id, qty_change::text, balance_after::text
         FROM stock_movements
        WHERE warehouse_id = $1
        ORDER BY id`,
      [created.id],
    );
    const batchesAfter = await db.query<BatchSnapshotRow>(
      `SELECT id, warehouse_id, remaining_qty::text
         FROM inventory_batches
        WHERE warehouse_id = $1
        ORDER BY id`,
      [created.id],
    );
    expect(movementsAfter.rows).toEqual(movementsBefore.rows);
    expect(batchesAfter.rows).toEqual(batchesBefore.rows);

    const inactiveRead = await request(server())
      .get(`/api/v1/inventory/warehouses/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord>(inactiveRead)).toMatchObject({
      id: created.id,
      isActive: false,
    });

    await expect(
      inventoryService.recordInbound({
        warehouseId: created.id,
        itemId: item.itemId,
        quantity: '1',
        unitCost: '2',
        batchNumber: 'WH-BATCH-2',
        movementType: 'PURCHASE_IN',
        refId: randomUUID(),
        createdBy: admin.userId,
      }),
    ).rejects.toBeInstanceOf(DomainValidationException);

    const batchesBlocked = await db.query<InventoryBatchRecord & QueryResultRow>(
      'SELECT id FROM inventory_batches WHERE warehouse_id = $1',
      [created.id],
    );
    expect(batchesBlocked.rows).toHaveLength(1);
    const movementsBlocked = await db.query<StockMovementRecord & QueryResultRow>(
      'SELECT id FROM stock_movements WHERE warehouse_id = $1',
      [created.id],
    );
    expect(movementsBlocked.rows).toHaveLength(1);

    await request(server())
      .patch(`/api/v1/inventory/warehouses/${created.id}`)
      .set(adminHeaders())
      .send({ isActive: true })
      .expect(200);

    await request(server())
      .patch(`/api/v1/inventory/warehouses/${created.id}`)
      .set(adminHeaders())
      .send({ nameAr: '   ' })
      .expect(422);
    await request(server())
      .patch(`/api/v1/inventory/warehouses/${created.id}`)
      .set(adminHeaders())
      .send({})
      .expect(422);
    await request(server())
      .patch(`/api/v1/inventory/warehouses/${randomUUID()}`)
      .set(adminHeaders())
      .send({ nameAr: 'Missing' })
      .expect(404);

    const second = await request(server())
      .post('/api/v1/inventory/warehouses')
      .set(adminHeaders('create-5'))
      .send({ code: 'WH-SECOND', nameAr: 'Second Warehouse', nameEn: 'Second EN' })
      .expect(201);
    const secondWarehouse = apiData<WarehouseRecord>(second);

    const duplicateCodeUpdate = await request(server())
      .patch(`/api/v1/inventory/warehouses/${secondWarehouse.id}`)
      .set(adminHeaders())
      .send({ code: 'wh-1b' })
      .expect(409);
    expect(duplicateCodeUpdate.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameUpdate = await request(server())
      .patch(`/api/v1/inventory/warehouses/${secondWarehouse.id}`)
      .set(adminHeaders())
      .send({ nameAr: 'updated warehouse' })
      .expect(409);
    expect(duplicateNameUpdate.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const unchanged = await request(server())
      .get(`/api/v1/inventory/warehouses/${secondWarehouse.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord>(unchanged)).toMatchObject({
      code: 'WH-SECOND',
      nameAr: 'Second Warehouse',
    });
  });

  it('supports filtering, search, and pagination while rejecting invalid queries', async () => {
    const seeds = [
      { code: 'WH-A', nameAr: 'شمال', nameEn: 'North Depot' },
      { code: 'WH-B', nameAr: 'جنوب', nameEn: 'South Depot' },
      { code: 'WH-C', nameAr: 'شرق', nameEn: 'East Depot' },
      { code: 'WH-D', nameAr: 'غرب', nameEn: 'West Depot' },
    ];
    const created: WarehouseRecord[] = [];
    for (const [index, payload] of seeds.entries()) {
      const response = await request(server())
        .post('/api/v1/inventory/warehouses')
        .set(adminHeaders(`seed-${index}`))
        .send(payload)
        .expect(201);
      created.push(apiData<WarehouseRecord>(response));
    }
    const inactive = created[3];
    await request(server())
      .patch(`/api/v1/inventory/warehouses/${inactive!.id}`)
      .set(adminHeaders())
      .send({ isActive: false })
      .expect(200);

    const all = await request(server())
      .get('/api/v1/inventory/warehouses')
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(all).map((warehouse) => warehouse.code)).toEqual([
      'WH-A',
      'WH-B',
      'WH-C',
      'WH-D',
    ]);
    expect(apiResponse<WarehouseRecord[]>(all).meta.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 4,
      totalPages: 1,
    });

    const byCode = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ code: 'wh-b' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(byCode).map((warehouse) => warehouse.code)).toEqual(['WH-B']);
    expect(apiResponse<WarehouseRecord[]>(byCode).meta.pagination?.total).toBe(1);

    const inactiveItems = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ isActive: 'false' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(inactiveItems).map((warehouse) => warehouse.code)).toEqual([
      'WH-D',
    ]);

    const activeItems = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ isActive: 'true' })
      .set(adminHeaders())
      .expect(200);
    expect(apiResponse<WarehouseRecord[]>(activeItems).meta.pagination?.total).toBe(3);

    const searchByCode = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ search: 'wh-c' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(searchByCode).map((warehouse) => warehouse.code)).toEqual([
      'WH-C',
    ]);

    const searchByNameEn = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ search: 'north' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(searchByNameEn).map((warehouse) => warehouse.code)).toEqual([
      'WH-A',
    ]);

    const searchByNameAr = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ search: 'جنوب' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(searchByNameAr).map((warehouse) => warehouse.code)).toEqual([
      'WH-B',
    ]);

    const escapedWildcard = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ search: '%' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(escapedWildcard)).toHaveLength(0);

    const firstPage = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ page: 1, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const firstPageItems = apiData<WarehouseRecord[]>(firstPage);
    expect(firstPageItems).toHaveLength(2);
    expect(apiResponse<WarehouseRecord[]>(firstPage).meta.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const secondPage = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ page: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const secondPageItems = apiData<WarehouseRecord[]>(secondPage);
    expect(secondPageItems).toHaveLength(2);
    expect(apiResponse<WarehouseRecord[]>(secondPage).meta.pagination).toEqual({
      page: 2,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });
    expect(secondPageItems.map((warehouse) => warehouse.id)).toEqual(
      expect.not.arrayContaining(firstPageItems.map((warehouse) => warehouse.id)),
    );

    const offsetPage = await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ offset: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<WarehouseRecord[]>(offsetPage).map((warehouse) => warehouse.id)).toEqual(
      secondPageItems.map((warehouse) => warehouse.id),
    );

    await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ limit: 0 })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ limit: 101 })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ isActive: 'maybe' })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/inventory/warehouses')
      .query({ code: 'invalid code with spaces' })
      .set(adminHeaders())
      .expect(400);
    await request(server()).get('/api/v1/inventory/warehouses').expect(401);
  });
});
