import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import type { ItemRecord, ItemUomRecord, UomRecord } from '../../src/modules/catalog/catalog.types';
import {
  requireRow,
  seedActor,
  seedCategory,
  seedOpeningStock,
  seedWarehouse,
  type SeededActor,
} from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface ItemRefRow extends QueryResultRow {
  id: string;
  category_id: string;
  base_uom_id: string;
  sku: string;
}

interface ItemUomRefRow extends QueryResultRow {
  id: string;
  item_id: string;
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

describe('Units of measure master data (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let admin: SeededActor;
  let cashier: SeededActor;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
  });

  beforeEach(async () => {
    await db.reset();
    admin = await seedActor(db, { username: 'admin', roleCode: 'admin' });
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

  function cashierHeaders(key?: string): Record<string, string> {
    return {
      'x-actor-id': cashier.userId,
      ...(key === undefined ? {} : { 'idempotency-key': key }),
    };
  }

  function uomPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      code: 'kg',
      nameAr: '  كيلوغرام  ',
      nameEn: ' Kilogram ',
      dimension: 'MASS',
      ...overrides,
    };
  }

  async function createUom(payload: Record<string, unknown>, key: string): Promise<UomRecord> {
    const response = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders(key))
      .send(payload)
      .expect(201);
    return apiData<UomRecord>(response);
  }

  it('creates idempotently, reads, updates metadata, and protects base UoM and ledger references', async () => {
    await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders())
      .send(uomPayload())
      .expect(400);

    await request(server())
      .post('/api/v1/catalog/uoms')
      .set(cashierHeaders('cashier-uom-1'))
      .send(uomPayload())
      .expect(403);

    const createdResponse = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-uom-1'))
      .send(uomPayload())
      .expect(201);
    const created = apiData<UomRecord>(createdResponse);
    expect(created).toMatchObject({
      code: 'KG',
      nameAr: 'كيلوغرام',
      nameEn: 'Kilogram',
      dimension: 'MASS',
      isActive: true,
    });

    const replayResponse = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-uom-1'))
      .send(uomPayload())
      .expect(201);
    expect(apiData<UomRecord>(replayResponse).id).toBe(created.id);

    const uomCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM units_of_measure WHERE code = $1',
      ['KG'],
    );
    expect(requireRow(uomCount.rows, 'uom count').count).toBe(1);

    const duplicateCode = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-uom-2'))
      .send(uomPayload({ code: 'kg', nameAr: 'كيلو آخر', nameEn: 'Other Kilogram' }))
      .expect(409);
    expect(duplicateCode.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameAr = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-uom-3'))
      .send(uomPayload({ code: 'KG-AR', nameAr: '  كيلوغرام  ', nameEn: 'Kilogram AR' }))
      .expect(409);
    expect(duplicateNameAr.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameEn = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-uom-4'))
      .send(uomPayload({ code: 'KG-EN', nameAr: 'كيلوغرام إنجليزي', nameEn: 'kilogram' }))
      .expect(409);
    expect(duplicateNameEn.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-blank-name'))
      .send(uomPayload({ code: 'KG-BLANK', nameAr: '   ', nameEn: 'Blank Name' }))
      .expect(422);

    await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-bad-dimension'))
      .send(
        uomPayload({ code: 'KG-DIM', nameAr: 'بعد خاطئ', nameEn: 'Bad Dim', dimension: 'TIME' }),
      )
      .expect(400);

    await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-bad-code'))
      .send(uomPayload({ code: 'bad code', nameAr: 'رمز خاطئ', nameEn: 'Bad Code' }))
      .expect(400);

    const fetched = await request(server())
      .get(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord>(fetched)).toMatchObject({ id: created.id, code: 'KG' });

    await request(server())
      .get(`/api/v1/catalog/uoms/${randomUUID()}`)
      .set(adminHeaders())
      .expect(404);
    await request(server()).get(`/api/v1/catalog/uoms/${created.id}`).expect(401);
    await request(server()).get('/api/v1/catalog/uoms/not-a-uuid').set(adminHeaders()).expect(400);

    const gram = await createUom(
      { code: 'g', nameAr: 'غرام', nameEn: 'Gram', dimension: 'MASS' },
      'create-gram',
    );

    const categoryId = await seedCategory(db, { code: 'CAT-UOM' });
    const itemResponse = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-uom-item'))
      .send({
        categoryId,
        baseUomId: created.id,
        sku: 'UOM-ITEM-1',
        nameAr: 'منتج مرتبط بالوحدة',
        nameEn: 'UoM Item',
        itemType: 'STOCKED',
      })
      .expect(201);
    const item = apiData<ItemRecord>(itemResponse);

    const altResponse = await request(server())
      .post(`/api/v1/catalog/items/${item.id}/uoms`)
      .set(adminHeaders())
      .send({ uomId: gram.id, conversionFactor: '1000' })
      .expect(201);
    const altItemUom = apiData<ItemUomRecord>(altResponse);
    expect(altItemUom).toMatchObject({
      itemId: item.id,
      uomId: gram.id,
      conversionFactor: '1000.0000000000',
      isBase: false,
    });

    const warehouseId = await seedWarehouse(db, { code: 'WH-UOM' });
    await seedOpeningStock(db, {
      warehouseId,
      itemId: item.id,
      quantity: '5',
      unitCost: '10',
      batchNumber: 'UOM-BATCH-1',
      createdBy: admin.userId,
    });

    const itemRowsBefore = await db.query<ItemRefRow>(
      `SELECT id, category_id, base_uom_id, sku
         FROM items
        WHERE base_uom_id = $1
        ORDER BY id`,
      [created.id],
    );
    const itemUomRowsBefore = await db.query<ItemUomRefRow>(
      `SELECT id, item_id, uom_id, conversion_factor::text, is_base
         FROM item_uoms
        WHERE item_id = $1
        ORDER BY id`,
      [item.id],
    );
    const stockRowsBefore = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE item_id = $1',
      [item.id],
    );
    expect(itemRowsBefore.rows).toHaveLength(1);
    expect(itemUomRowsBefore.rows).toHaveLength(2);
    expect(requireRow(stockRowsBefore.rows, 'stock movement count').count).toBe(1);

    await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(cashierHeaders())
      .send({ nameAr: 'تحديث محظور' })
      .expect(403);

    await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .send({ dimension: 'VOLUME' })
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/uoms/${gram.id}`)
      .set(adminHeaders())
      .send({ dimension: 'VOLUME' })
      .expect(422);

    const updatedResponse = await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .send({
        code: 'kg-2',
        nameAr: '  كيلوغرام محدث  ',
        nameEn: null,
        isActive: false,
      })
      .expect(200);
    expect(apiData<UomRecord>(updatedResponse)).toMatchObject({
      id: created.id,
      code: 'KG-2',
      nameAr: 'كيلوغرام محدث',
      nameEn: null,
      dimension: 'MASS',
      isActive: false,
    });

    await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-item-inactive-base'))
      .send({
        categoryId,
        baseUomId: created.id,
        sku: 'UOM-ITEM-INACTIVE',
        nameAr: 'منتج بوحدة غير نشطة',
        itemType: 'STOCKED',
      })
      .expect(422);

    const inactiveCreated = await request(server())
      .get(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord>(inactiveCreated).isActive).toBe(false);

    const itemAfterDeactivation = await request(server())
      .get(`/api/v1/catalog/items/${item.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord>(itemAfterDeactivation)).toMatchObject({
      id: item.id,
      baseUomId: created.id,
    });

    const itemRowsAfter = await db.query<ItemRefRow>(
      `SELECT id, category_id, base_uom_id, sku
         FROM items
        WHERE base_uom_id = $1
        ORDER BY id`,
      [created.id],
    );
    const itemUomRowsAfter = await db.query<ItemUomRefRow>(
      `SELECT id, item_id, uom_id, conversion_factor::text, is_base
         FROM item_uoms
        WHERE item_id = $1
        ORDER BY id`,
      [item.id],
    );
    const stockRowsAfter = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM stock_movements WHERE item_id = $1',
      [item.id],
    );
    expect(itemRowsAfter.rows).toEqual(itemRowsBefore.rows);
    expect(itemUomRowsAfter.rows).toEqual(itemUomRowsBefore.rows);
    expect(stockRowsAfter.rows).toEqual(stockRowsBefore.rows);

    await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .send({ isActive: true })
      .expect(200);

    const meter = await createUom(
      { code: 'M-LEN', nameAr: 'متر', nameEn: 'Meter', dimension: 'LENGTH' },
      'create-meter',
    );
    const changedDimension = await request(server())
      .patch(`/api/v1/catalog/uoms/${meter.id}`)
      .set(adminHeaders())
      .send({ dimension: 'COUNT' })
      .expect(200);
    expect(apiData<UomRecord>(changedDimension).dimension).toBe('COUNT');

    await request(server())
      .patch(`/api/v1/catalog/uoms/${meter.id}`)
      .set(adminHeaders())
      .send({ isActive: false })
      .expect(200);

    await request(server())
      .post(`/api/v1/catalog/items/${item.id}/uoms`)
      .set(adminHeaders())
      .send({ uomId: meter.id, conversionFactor: '2' })
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .send({})
      .expect(422);
    await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .send({ dimension: 'MASS' })
      .expect(200);
    await request(server())
      .patch(`/api/v1/catalog/uoms/${created.id}`)
      .set(adminHeaders())
      .send({ isFeatured: true })
      .expect(400);
    await request(server())
      .patch(`/api/v1/catalog/uoms/${randomUUID()}`)
      .set(adminHeaders())
      .send({ nameAr: 'وحدة مفقودة' })
      .expect(404);
    await request(server())
      .patch('/api/v1/catalog/uoms/not-a-uuid')
      .set(adminHeaders())
      .send({ nameAr: 'وحدة' })
      .expect(400);

    const second = await createUom(
      { code: 'KG-SECOND', nameAr: 'وحدة ثانية', nameEn: 'Second Unit', dimension: 'MASS' },
      'create-second',
    );

    const duplicateUpdateCode = await request(server())
      .patch(`/api/v1/catalog/uoms/${second.id}`)
      .set(adminHeaders())
      .send({ code: 'kg-2' })
      .expect(409);
    expect(duplicateUpdateCode.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateUpdateNameAr = await request(server())
      .patch(`/api/v1/catalog/uoms/${second.id}`)
      .set(adminHeaders())
      .send({ nameAr: '  كيلوغرام محدث  ' })
      .expect(409);
    expect(duplicateUpdateNameAr.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateUpdateNameEn = await request(server())
      .patch(`/api/v1/catalog/uoms/${second.id}`)
      .set(adminHeaders())
      .send({ nameEn: ' gram ' })
      .expect(409);
    expect(duplicateUpdateNameEn.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const unchanged = await request(server())
      .get(`/api/v1/catalog/uoms/${second.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord>(unchanged)).toMatchObject({
      code: 'KG-SECOND',
      nameAr: 'وحدة ثانية',
      nameEn: 'Second Unit',
      dimension: 'MASS',
    });
  });

  it('supports filtering, search, and pagination while rejecting invalid queries', async () => {
    const created = [
      await createUom(
        { code: 'kg-list', nameAr: 'كيلو', nameEn: 'Kilogram List', dimension: 'MASS' },
        'seed-uom-1',
      ),
      await createUom(
        { code: 'g-list', nameAr: 'غرام', nameEn: 'Gram List', dimension: 'MASS' },
        'seed-uom-2',
      ),
      await createUom(
        { code: 'l-list', nameAr: 'لتر', nameEn: 'Liter List', dimension: 'VOLUME' },
        'seed-uom-3',
      ),
      await createUom(
        { code: 'pcs-list', nameAr: 'قطعة', nameEn: 'Piece List', dimension: 'COUNT' },
        'seed-uom-4',
      ),
    ];
    const inactive = created[3]!;
    await request(server())
      .patch(`/api/v1/catalog/uoms/${inactive.id}`)
      .set(adminHeaders())
      .send({ isActive: false })
      .expect(200);

    await request(server()).get('/api/v1/catalog/uoms').expect(401);

    const all = await request(server()).get('/api/v1/catalog/uoms').set(adminHeaders()).expect(200);
    expect(apiData<UomRecord[]>(all).map((uom) => uom.code)).toEqual([
      'G-LIST',
      'KG-LIST',
      'L-LIST',
      'PCS-LIST',
    ]);
    expect(apiResponse<UomRecord[]>(all).meta.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 4,
      totalPages: 1,
    });

    const byDimension = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ dimension: 'MASS' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(byDimension).map((uom) => uom.code)).toEqual(['G-LIST', 'KG-LIST']);

    const byCode = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ code: 'kg-list' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(byCode).map((uom) => uom.code)).toEqual(['KG-LIST']);

    const inactiveItems = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ isActive: 'false' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(inactiveItems).map((uom) => uom.code)).toEqual(['PCS-LIST']);

    const activeItems = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ isActive: 'true' })
      .set(adminHeaders())
      .expect(200);
    expect(apiResponse<UomRecord[]>(activeItems).meta.pagination?.total).toBe(3);

    const searchByCode = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ search: 'kg-list' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(searchByCode).map((uom) => uom.code)).toEqual(['KG-LIST']);

    const searchByNameAr = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ search: 'غرام' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(searchByNameAr).map((uom) => uom.code)).toEqual(['G-LIST']);

    const searchByNameEn = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ search: 'liter list' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(searchByNameEn).map((uom) => uom.code)).toEqual(['L-LIST']);

    const escapedWildcard = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ search: '%' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(escapedWildcard)).toHaveLength(0);

    const firstPage = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ page: 1, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const firstPageItems = apiData<UomRecord[]>(firstPage);
    expect(firstPageItems.map((uom) => uom.code)).toEqual(['G-LIST', 'KG-LIST']);
    expect(apiResponse<UomRecord[]>(firstPage).meta.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const secondPage = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ page: 2, pageSize: 2 })
      .set(adminHeaders())
      .expect(200);
    const secondPageItems = apiData<UomRecord[]>(secondPage);
    expect(secondPageItems.map((uom) => uom.code)).toEqual(['L-LIST', 'PCS-LIST']);
    expect(apiResponse<UomRecord[]>(secondPage).meta.pagination).toEqual({
      page: 2,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const offsetPage = await request(server())
      .get('/api/v1/catalog/uoms')
      .query({ offset: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<UomRecord[]>(offsetPage).map((uom) => uom.id)).toEqual(
      secondPageItems.map((uom) => uom.id),
    );

    for (const query of [
      { limit: 0 },
      { limit: 101 },
      { page: 0 },
      { offset: -1 },
      { dimension: 'TIME' },
      { isActive: 'maybe' },
      { code: 'bad code' },
    ]) {
      await request(server())
        .get('/api/v1/catalog/uoms')
        .query(query)
        .set(adminHeaders())
        .expect(400);
    }
  });
});
