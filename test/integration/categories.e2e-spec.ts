import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import type {
  CategoryRecord,
  ItemRecord,
  UomRecord,
} from '../../src/modules/catalog/catalog.types';
import { requireRow, seedActor, type SeededActor } from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface ItemCategoryRow extends QueryResultRow {
  category_id: string;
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

describe('Categories master data (integration)', () => {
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

  function categoryPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      code: 'cat-root',
      nameAr: '  الفئة الرئيسية  ',
      nameEn: ' Main Category ',
      ...overrides,
    };
  }

  async function createCategory(
    payload: Record<string, unknown>,
    key: string,
  ): Promise<CategoryRecord> {
    const response = await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders(key))
      .send(payload)
      .expect(201);
    return apiData<CategoryRecord>(response);
  }

  it('creates idempotently, reads, updates metadata, soft-deactivates, and protects hierarchy and item references', async () => {
    await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders())
      .send(categoryPayload())
      .expect(400);

    await request(server())
      .post('/api/v1/catalog/categories')
      .set(cashierHeaders('cashier-create-1'))
      .send(categoryPayload())
      .expect(403);

    const createdResponse = await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-1'))
      .send(categoryPayload())
      .expect(201);
    const created = apiData<CategoryRecord>(createdResponse);
    expect(created).toMatchObject({
      parentId: null,
      code: 'CAT-ROOT',
      nameAr: 'الفئة الرئيسية',
      nameEn: 'Main Category',
      isActive: true,
    });

    const replayResponse = await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-1'))
      .send(categoryPayload())
      .expect(201);
    expect(apiData<CategoryRecord>(replayResponse).id).toBe(created.id);

    const categoryCount = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM categories WHERE code = $1',
      ['CAT-ROOT'],
    );
    expect(requireRow(categoryCount.rows, 'category count').count).toBe(1);

    const duplicateCode = await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-2'))
      .send(categoryPayload({ code: 'cat-root', nameAr: 'اسم آخر', nameEn: 'Other EN' }))
      .expect(409);
    expect(duplicateCode.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameAr = await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-3'))
      .send(
        categoryPayload({
          code: 'CAT-NAME-AR',
          nameAr: '  الفئة الرئيسية  ',
          nameEn: 'Another EN',
        }),
      )
      .expect(409);
    expect(duplicateNameAr.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateNameEn = await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-4'))
      .send(categoryPayload({ code: 'CAT-NAME-EN', nameAr: 'اسم آخر', nameEn: 'main category' }))
      .expect(409);
    expect(duplicateNameEn.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const fetched = await request(server())
      .get(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord>(fetched)).toMatchObject({ id: created.id, code: 'CAT-ROOT' });

    await request(server())
      .get(`/api/v1/catalog/categories/${randomUUID()}`)
      .set(adminHeaders())
      .expect(404);
    await request(server()).get(`/api/v1/catalog/categories/${created.id}`).expect(401);
    await request(server())
      .get('/api/v1/catalog/categories/not-a-uuid')
      .set(adminHeaders())
      .expect(400);

    const child = await createCategory(
      {
        parentId: created.id,
        code: 'cat-child',
        nameAr: 'الفئة الفرعية',
        nameEn: 'Child Category',
      },
      'create-child',
    );
    expect(child.parentId).toBe(created.id);

    await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(cashierHeaders())
      .send({ nameAr: 'تحديث محظور' })
      .expect(403);

    await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({ parentId: created.id })
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({ parentId: child.id })
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({ parentId: randomUUID() })
      .expect(404);

    const clearedParent = await request(server())
      .patch(`/api/v1/catalog/categories/${child.id}`)
      .set(adminHeaders())
      .send({ parentId: null })
      .expect(200);
    expect(apiData<CategoryRecord>(clearedParent).parentId).toBeNull();

    const reattached = await request(server())
      .patch(`/api/v1/catalog/categories/${child.id}`)
      .set(adminHeaders())
      .send({ parentId: created.id })
      .expect(200);
    expect(apiData<CategoryRecord>(reattached).parentId).toBe(created.id);

    const uomResponse = await request(server())
      .post('/api/v1/catalog/uoms')
      .set(adminHeaders('create-category-uom'))
      .send({ code: 'PCS-CAT', nameAr: 'قطعة', nameEn: 'Piece', dimension: 'COUNT' })
      .expect(201);
    const uom = apiData<UomRecord>(uomResponse);

    const itemResponse = await request(server())
      .post('/api/v1/catalog/items')
      .set(adminHeaders('create-category-item'))
      .send({
        categoryId: created.id,
        baseUomId: uom.id,
        sku: 'CAT-ITEM-1',
        nameAr: 'منتج مرتبط بالفئة',
        nameEn: 'Category Item',
        itemType: 'STOCKED',
      })
      .expect(201);
    const item = apiData<ItemRecord>(itemResponse);

    const updatedResponse = await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({
        code: 'cat-root-2',
        nameAr: '  الفئة الرئيسية المحدثة  ',
        nameEn: null,
        isActive: false,
      })
      .expect(200);
    expect(apiData<CategoryRecord>(updatedResponse)).toMatchObject({
      id: created.id,
      parentId: null,
      code: 'CAT-ROOT-2',
      nameAr: 'الفئة الرئيسية المحدثة',
      nameEn: null,
      isActive: false,
    });

    const referencedItem = await request(server())
      .get(`/api/v1/catalog/items/${item.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<ItemRecord>(referencedItem)).toMatchObject({
      id: item.id,
      categoryId: created.id,
      sku: 'CAT-ITEM-1',
    });

    const itemCategory = await db.query<ItemCategoryRow>(
      'SELECT category_id FROM items WHERE id = $1',
      [item.id],
    );
    expect(requireRow(itemCategory.rows, 'item category').category_id).toBe(created.id);

    const reactivated = await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({ isActive: true })
      .expect(200);
    expect(apiData<CategoryRecord>(reactivated).isActive).toBe(true);

    await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({})
      .expect(422);

    await request(server())
      .patch(`/api/v1/catalog/categories/${created.id}`)
      .set(adminHeaders())
      .send({ isFeatured: true })
      .expect(400);

    await request(server())
      .patch(`/api/v1/catalog/categories/${randomUUID()}`)
      .set(adminHeaders())
      .send({ nameAr: 'فئة مفقودة' })
      .expect(404);

    const second = await createCategory(
      { code: 'CAT-2', nameAr: 'فئة ثانية', nameEn: 'Second Category' },
      'create-second',
    );

    const duplicateUpdateCode = await request(server())
      .patch(`/api/v1/catalog/categories/${second.id}`)
      .set(adminHeaders())
      .send({ code: 'cat-root-2' })
      .expect(409);
    expect(duplicateUpdateCode.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateUpdateNameAr = await request(server())
      .patch(`/api/v1/catalog/categories/${second.id}`)
      .set(adminHeaders())
      .send({ nameAr: '  الفئة الرئيسية المحدثة  ' })
      .expect(409);
    expect(duplicateUpdateNameAr.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const duplicateUpdateNameEn = await request(server())
      .patch(`/api/v1/catalog/categories/${second.id}`)
      .set(adminHeaders())
      .send({ nameEn: ' child category ' })
      .expect(409);
    expect(duplicateUpdateNameEn.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-blank-name'))
      .send(categoryPayload({ code: 'CAT-BLANK', nameAr: '   ', nameEn: 'Blank AR' }))
      .expect(422);

    await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-missing-parent'))
      .send(
        categoryPayload({
          parentId: randomUUID(),
          code: 'CAT-MISSING-PARENT',
          nameAr: 'فئة بلا أب',
          nameEn: 'Missing Parent',
        }),
      )
      .expect(404);

    await request(server())
      .post('/api/v1/catalog/categories')
      .set(adminHeaders('create-invalid-code'))
      .send(categoryPayload({ code: 'bad code', nameAr: 'فئة', nameEn: 'Invalid Code' }))
      .expect(400);
  });

  it('supports filtering, search, and pagination while rejecting invalid queries', async () => {
    const rootA = await createCategory(
      { code: 'ROOT-A', nameAr: 'مواد غذائية', nameEn: 'Food' },
      'seed-root-a',
    );
    await createCategory(
      { parentId: rootA.id, code: 'CHILD-A', nameAr: 'أرز', nameEn: 'Rice' },
      'seed-child-a',
    );
    const rootB = await createCategory(
      { code: 'ROOT-B', nameAr: 'مشروبات', nameEn: 'Drinks' },
      'seed-root-b',
    );
    await request(server())
      .patch(`/api/v1/catalog/categories/${rootB.id}`)
      .set(adminHeaders())
      .send({ isActive: false })
      .expect(200);
    await createCategory({ code: 'ROOT-C', nameAr: 'تنظيف', nameEn: 'Cleaning' }, 'seed-root-c');

    await request(server()).get('/api/v1/catalog/categories').expect(401);

    const all = await request(server())
      .get('/api/v1/catalog/categories')
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(all).map((category) => category.code)).toEqual([
      'CHILD-A',
      'ROOT-A',
      'ROOT-B',
      'ROOT-C',
    ]);
    expect(apiResponse<CategoryRecord[]>(all).meta.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 4,
      totalPages: 1,
    });

    const byParent = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ parentId: rootA.id })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(byParent).map((category) => category.code)).toEqual([
      'CHILD-A',
    ]);

    const byCode = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ code: 'root-a' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(byCode).map((category) => category.code)).toEqual(['ROOT-A']);

    const inactive = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ isActive: 'false' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(inactive).map((category) => category.code)).toEqual([
      'ROOT-B',
    ]);

    const active = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ isActive: 'true' })
      .set(adminHeaders())
      .expect(200);
    expect(apiResponse<CategoryRecord[]>(active).meta.pagination?.total).toBe(3);

    const searchByCode = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ search: 'CHILD' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(searchByCode).map((category) => category.code)).toEqual([
      'CHILD-A',
    ]);

    const searchByNameAr = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ search: 'أرز' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(searchByNameAr).map((category) => category.code)).toEqual([
      'CHILD-A',
    ]);

    const searchByNameEn = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ search: 'clean' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(searchByNameEn).map((category) => category.code)).toEqual([
      'ROOT-C',
    ]);

    const escapedWildcard = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ search: '%' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(escapedWildcard)).toHaveLength(0);

    const firstPage = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ page: 1, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const firstPageCategories = apiData<CategoryRecord[]>(firstPage);
    expect(firstPageCategories.map((category) => category.code)).toEqual(['CHILD-A', 'ROOT-A']);
    expect(apiResponse<CategoryRecord[]>(firstPage).meta.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const secondPage = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ page: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const secondPageCategories = apiData<CategoryRecord[]>(secondPage);
    expect(secondPageCategories.map((category) => category.code)).toEqual(['ROOT-B', 'ROOT-C']);
    expect(apiResponse<CategoryRecord[]>(secondPage).meta.pagination).toEqual({
      page: 2,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const offsetPage = await request(server())
      .get('/api/v1/catalog/categories')
      .query({ offset: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<CategoryRecord[]>(offsetPage).map((category) => category.id)).toEqual(
      secondPageCategories.map((category) => category.id),
    );

    for (const query of [
      { limit: 0 },
      { limit: 101 },
      { page: 0 },
      { offset: -1 },
      { parentId: 'not-a-uuid' },
      { isActive: 'maybe' },
      { code: 'bad code' },
    ]) {
      await request(server())
        .get('/api/v1/catalog/categories')
        .query(query)
        .set(adminHeaders())
        .expect(400);
    }
  });
});
