import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import type { ItemRecord } from '../../src/modules/catalog/catalog.types';
import {
  requireRow,
  seedActor,
  seedCategory,
  seedItem,
  seedOpeningStock,
  seedUom,
  seedWarehouse,
  type SeededActor,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface ItemUomRow extends QueryResultRow {
  id: string;
  uom_id: string;
  conversion_factor: string;
  is_base: boolean;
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

describe('Catalog items (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let admin: SeededActor;
  let cashier: SeededActor;
  let categoryId: string;
  let secondCategoryId: string;
  let countUomId: string;
  let massUomId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
  });

  beforeEach(async () => {
    await db.reset();
    admin = await seedActor(db, { username: 'admin', roleCode: 'admin' });
    cashier = await seedActor(db, { username: 'cashier', roleCode: 'cashier' });
    categoryId = await seedCategory(db, { code: 'CAT-1' });
    secondCategoryId = await seedCategory(db, { code: 'CAT-2' });
    countUomId = await seedUom(db, { code: 'PCS', dimension: 'COUNT' });
    massUomId = await seedUom(db, { code: 'KG', dimension: 'MASS' });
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

  function cashierHeaders(key?: string): Record<string, string> {
    return {
      'x-actor-id': cashier.userId,
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    };
  }

  function itemPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      categoryId,
      baseUomId: countUomId,
      sku: 'sku-001',
      nameAr: 'صنف أول',
      nameEn: 'First Item',
      itemType: 'STOCKED',
      minStockAlert: '1.5',
      ...overrides,
    };
  }

  it('creates idempotently, reads, updates metadata, and protects base UoM and ledger rules', async () => {
    await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders())
      .send(itemPayload())
      .expect(400);

    await request(server())
      .post('/api/v1/catalog/items')
      .set(cashierHeaders('cashier-item-1'))
      .send(itemPayload())
      .expect(403);

    const createdResponse = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-item-1'))
      .send(itemPayload())
      .expect(201);
    const created = apiData<ItemRecord>(createdResponse);
    expect(created).toMatchObject({
      categoryId,
      baseUomId: countUomId,
      sku: 'SKU-001',
      nameAr: 'صنف أول',
      nameEn: 'First Item',
      itemType: 'STOCKED',
      minStockAlert: '1.500000',
      isActive: true,
    });

    const replayResponse = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-item-1'))
      .send(itemPayload())
      .expect(201);
    expect(apiData<ItemRecord>(replayResponse).id).toBe(created.id);

    const itemCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM items WHERE sku = $1',
      ['SKU-001'],
    );
    expect(requireRow(itemCount.rows, 'item count').count).toBe(1);

    const duplicateResponse = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-item-2'))
      .send(itemPayload())
      .expect(409);
    expect(duplicateResponse.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const baseRowsBefore = await db.query<ItemUomRow>(
      `SELECT id, uom_id, conversion_factor::text, is_base
         FROM item_uoms
        WHERE item_id = $1
        ORDER BY is_base DESC, id`,
      [created.id],
    );
    expect(requireRow(baseRowsBefore.rows, 'base item uom')).toMatchObject({
      uom_id: countUomId,
      conversion_factor: '1.0000000000',
      is_base: true,
    });
    expect(baseRowsBefore.rows).toHaveLength(1);

    const fetched = await request(server())
      .get(`/api/v1/catalog/items/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord>(fetched)).toMatchObject({ id: created.id, sku: 'SKU-001' });

    await request(server())
      .get(`/api/v1/catalog/items/${randomUUID()}`)
      .set(adminHeaders())
      .expect(404);
    await request(server()).get(`/api/v1/catalog/items/${created.id}`).expect(401);
    await request(server()).get('/api/v1/catalog/items/not-a-uuid').set(adminHeaders()).expect(400);

    await request(server())
      .patch(`/api/v1/catalog/items/${created.id}`)
      .set(cashierHeaders())
      .send({ nameAr: 'Forbidden Update' })
      .expect(403);

    const updatedResponse = await request(server())
      .patch(`/api/v1/catalog/items/${created.id}`)
      .set(adminHeaders())
      .send({
        categoryId: secondCategoryId,
        nameAr: ' Updated Item ',
        nameEn: null,
        minStockAlert: null,
        isActive: false,
      })
      .expect(200);
    expect(apiData<ItemRecord>(updatedResponse)).toMatchObject({
      id: created.id,
      categoryId: secondCategoryId,
      baseUomId: countUomId,
      sku: 'SKU-001',
      nameAr: 'Updated Item',
      nameEn: null,
      minStockAlert: null,
      isActive: false,
    });

    const baseRowsAfterUpdate = await db.query<ItemUomRow>(
      `SELECT id, uom_id, conversion_factor::text, is_base
         FROM item_uoms
        WHERE item_id = $1
        ORDER BY is_base DESC, id`,
      [created.id],
    );
    expect(baseRowsAfterUpdate.rows).toEqual(baseRowsBefore.rows);

    await request(server())
      .patch(`/api/v1/catalog/items/${created.id}`)
      .set(adminHeaders())
      .send({ baseUomId: massUomId })
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/items/${created.id}`)
      .set(adminHeaders())
      .send({})
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/items/${randomUUID()}`)
      .set(adminHeaders())
      .send({ nameAr: 'Missing Item' })
      .expect(404);

    const second = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-item-3'))
      .send(itemPayload({ sku: 'SKU-002', baseUomId: massUomId, itemType: 'NON_STOCKED' }))
      .expect(201);
    const secondItem = apiData<ItemRecord>(second);

    const duplicateUpdate = await request(server())
      .patch(`/api/v1/catalog/items/${secondItem.id}`)
      .set(adminHeaders())
      .send({ sku: 'sku-001' })
      .expect(409);
    expect(duplicateUpdate.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const warehouseId = await seedWarehouse(db, { code: 'WH-ITEM' });
    await seedOpeningStock(db, {
      warehouseId,
      itemId: created.id,
      quantity: '5',
      unitCost: '10',
      batchNumber: 'B-1',
      createdBy: admin.userId,
    });

    const movementsBefore = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE item_id = $1',
      [created.id],
    );
    const movementCountBefore = requireRow(movementsBefore.rows, 'movement count').count;
    expect(movementCountBefore).toBe(1);

    await request(server())
      .patch(`/api/v1/catalog/items/${created.id}`)
      .set(adminHeaders())
      .send({ sku: 'SKU-CHANGED' })
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/items/${created.id}`)
      .set(adminHeaders())
      .send({ sku: 'sku-001', nameAr: 'Renamed After Stock' })
      .expect(200);

    const movementCountAfter = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE item_id = $1',
      [created.id],
    );
    expect(requireRow(movementCountAfter.rows, 'movement count after').count).toBe(1);
    const finalBaseRows = await db.query<ItemUomRow>(
      `SELECT id, uom_id, conversion_factor::text, is_base
         FROM item_uoms
        WHERE item_id = $1`,
      [created.id],
    );
    expect(finalBaseRows.rows).toEqual(expect.arrayContaining(baseRowsBefore.rows));
    expect(finalBaseRows.rows).toHaveLength(1);
  });

  it('supports filtering, search, and pagination while rejecting invalid queries', async () => {
    const first = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('seed-item-1'))
      .send(itemPayload({ sku: 'ALPHA-001', nameAr: 'سكر أبيض', nameEn: 'White Sugar' }))
      .expect(201);
    const firstItem = apiData<ItemRecord>(first);

    await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('seed-item-2'))
      .send(
        itemPayload({
          categoryId: secondCategoryId,
          baseUomId: massUomId,
          sku: 'BETA-001',
          nameAr: 'أرز',
          nameEn: 'Rice Bag',
          itemType: 'NON_STOCKED',
        }),
      )
      .expect(201);

    await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('seed-item-3'))
      .send(itemPayload({ sku: 'GAMMA-001', nameAr: 'زيت', nameEn: null, itemType: 'SERVICE' }))
      .expect(201);

    const inactive = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('seed-item-4'))
      .send(itemPayload({ sku: 'DELTA-001', nameAr: 'دقيق', nameEn: 'Flour' }))
      .expect(201);
    await request(server())
      .patch(`/api/v1/catalog/items/${apiData<ItemRecord>(inactive).id}`)
      .set(adminHeaders())
      .send({ isActive: false })
      .expect(200);

    const byCategory = await request(server())
      .get('/api/v1/catalog/items')
      .query({ categoryId: secondCategoryId })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(byCategory).map((item) => item.sku)).toEqual(['BETA-001']);
    expect(apiResponse<ItemRecord[]>(byCategory).meta.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 1,
      totalPages: 1,
    });

    const byBaseUom = await request(server())
      .get('/api/v1/catalog/items')
      .query({ baseUomId: massUomId })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(byBaseUom).map((item) => item.sku)).toEqual(['BETA-001']);

    const byType = await request(server())
      .get('/api/v1/catalog/items')
      .query({ itemType: 'STOCKED' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(byType).map((item) => item.sku)).toEqual(
      expect.arrayContaining(['ALPHA-001', 'DELTA-001']),
    );
    expect(apiData<ItemRecord[]>(byType)).toHaveLength(2);

    const inactiveItems = await request(server())
      .get('/api/v1/catalog/items')
      .query({ isActive: 'false' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(inactiveItems).map((item) => item.sku)).toEqual(['DELTA-001']);

    const activeItems = await request(server())
      .get('/api/v1/catalog/items')
      .query({ isActive: 'true' })
      .set(adminHeaders())
      .expect(200);
    expect(apiResponse<ItemRecord[]>(activeItems).meta.pagination?.total).toBe(3);

    const searchBySku = await request(server())
      .get('/api/v1/catalog/items')
      .query({ search: 'beta' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(searchBySku).map((item) => item.sku)).toEqual(['BETA-001']);

    const searchByNameAr = await request(server())
      .get('/api/v1/catalog/items')
      .query({ search: 'سكر' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(searchByNameAr).map((item) => item.sku)).toEqual(['ALPHA-001']);

    const searchByNameEn = await request(server())
      .get('/api/v1/catalog/items')
      .query({ search: 'bag' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(searchByNameEn).map((item) => item.sku)).toEqual(['BETA-001']);

    const escapedWildcard = await request(server())
      .get('/api/v1/catalog/items')
      .query({ search: '%' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(escapedWildcard)).toHaveLength(0);

    const firstPage = await request(server())
      .get('/api/v1/catalog/items')
      .query({ page: 1, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const firstPageItems = apiData<ItemRecord[]>(firstPage);
    expect(firstPageItems).toHaveLength(2);
    expect(apiResponse<ItemRecord[]>(firstPage).meta.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const secondPage = await request(server())
      .get('/api/v1/catalog/items')
      .query({ page: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const secondPageItems = apiData<ItemRecord[]>(secondPage);
    expect(secondPageItems).toHaveLength(2);
    expect(apiResponse<ItemRecord[]>(secondPage).meta.pagination).toEqual({
      page: 2,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });
    expect(secondPageItems.map((item) => item.id)).toEqual(
      expect.not.arrayContaining(firstPageItems.map((item) => item.id)),
    );

    const offsetPage = await request(server())
      .get('/api/v1/catalog/items')
      .query({ offset: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord[]>(offsetPage).map((item) => item.id)).toEqual(
      secondPageItems.map((item) => item.id),
    );

    await request(server())
      .get('/api/v1/catalog/items')
      .query({ limit: 0 })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/catalog/items')
      .query({ limit: 101 })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/catalog/items')
      .query({ itemType: 'UNKNOWN' })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/catalog/items')
      .query({ isActive: 'maybe' })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/catalog/items')
      .query({ categoryId: 'not-a-uuid' })
      .set(adminHeaders())
      .expect(400);
    await request(server()).get('/api/v1/catalog/items').expect(401);

    const fixtureItem = await seedItem(db, {
      categoryId,
      baseUomId: countUomId,
      sku: 'FIXTURE-001',
    });
    const fetchedFixture = await request(server())
      .get(`/api/v1/catalog/items/${fixtureItem.itemId}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord>(fetchedFixture).sku).toBe('FIXTURE-001');
    expect(firstItem.id).toBeDefined();
  });
});
