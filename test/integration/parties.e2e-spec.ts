import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import type { PartyRecord } from '../../src/modules/parties/parties.types';
import { requireRow, seedActor, type SeededActor } from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface BalanceRow extends QueryResultRow {
  current_balance: string;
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

describe('Parties master data (integration)', () => {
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

  function basePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      code: 'CUS-001',
      type: 'CUSTOMER',
      name: 'Customer One',
      ...overrides,
    };
  }

  it('creates idempotently, reads, updates metadata, and soft-deactivates without balance changes', async () => {
    const createPayload = basePayload({
      code: 'cus-001',
      name: '  Customer One  ',
      phone: ' 01000000001 ',
      creditLimit: '100.5',
    });

    await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders())
      .send(createPayload)
      .expect(400);

    await request(server())
      .post('/api/v1/parties')
      .set(cashierHeaders('cashier-create-1'))
      .send(createPayload)
      .expect(403);

    const createdResponse = await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('create-1'))
      .send(createPayload)
      .expect(201);
    const created = apiData<PartyRecord>(createdResponse);

    expect(created).toMatchObject({
      code: 'CUS-001',
      type: 'CUSTOMER',
      name: 'Customer One',
      phone: '01000000001',
      creditLimit: '100.5000',
      currentBalance: '0.0000',
      isActive: true,
    });

    const replayResponse = await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('create-1'))
      .send(createPayload)
      .expect(201);
    expect(apiData<PartyRecord>(replayResponse).id).toBe(created.id);

    const countAfterReplay = await db.query<CountRow>(
      'SELECT count(*)::int AS count FROM parties WHERE code = $1',
      ['CUS-001'],
    );
    expect(requireRow(countAfterReplay.rows, 'party count').count).toBe(1);

    const duplicateResponse = await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('create-2'))
      .send(basePayload())
      .expect(409);
    expect(duplicateResponse.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const fetched = await request(server())
      .get(`/api/v1/parties/${created.id}`)
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord>(fetched)).toMatchObject({ id: created.id, code: 'CUS-001' });

    await request(server()).get(`/api/v1/parties/${randomUUID()}`).set(adminHeaders()).expect(404);
    await request(server()).get(`/api/v1/parties/${created.id}`).expect(401);
    await request(server()).get('/api/v1/parties/not-a-uuid').set(adminHeaders()).expect(400);

    await db.query(`UPDATE parties SET current_balance = '125.5000' WHERE id = $1`, [created.id]);

    await request(server())
      .patch(`/api/v1/parties/${created.id}`)
      .set(cashierHeaders())
      .send({ name: 'Forbidden Update' })
      .expect(403);

    const updatedResponse = await request(server())
      .patch(`/api/v1/parties/${created.id}`)
      .set(adminHeaders())
      .send({
        code: 'cus-001a',
        name: ' Updated Customer ',
        phone: null,
        creditLimit: null,
        isActive: false,
      })
      .expect(200);
    const updated = apiData<PartyRecord>(updatedResponse);
    expect(updated).toMatchObject({
      id: created.id,
      code: 'CUS-001A',
      name: 'Updated Customer',
      phone: null,
      creditLimit: null,
      currentBalance: '125.5000',
      isActive: false,
    });

    const balance = await db.query<BalanceRow>(
      'SELECT current_balance::text AS current_balance FROM parties WHERE id = $1',
      [created.id],
    );
    expect(requireRow(balance.rows, 'party balance').current_balance).toBe('125.5000');

    await request(server())
      .patch(`/api/v1/parties/${created.id}`)
      .set(adminHeaders())
      .send({ currentBalance: '999' })
      .expect(400);

    await request(server())
      .patch(`/api/v1/parties/${created.id}`)
      .set(adminHeaders())
      .send({})
      .expect(422);

    await request(server())
      .patch(`/api/v1/parties/${randomUUID()}`)
      .set(adminHeaders())
      .send({ name: 'Missing Party' })
      .expect(404);

    const second = await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('create-3'))
      .send(basePayload({ code: 'SUP-001', type: 'SUPPLIER', name: 'Supplier One' }))
      .expect(201);
    expect(apiData<PartyRecord>(second).code).toBe('SUP-001');

    const duplicateUpdate = await request(server())
      .patch(`/api/v1/parties/${apiData<PartyRecord>(second).id}`)
      .set(adminHeaders())
      .send({ code: 'cus-001a' })
      .expect(409);
    expect(duplicateUpdate.body).toMatchObject({
      success: false,
      error: { code: 'DUPLICATE_RESOURCE' },
    });
  });

  it('rejects invalid create and update payloads', async () => {
    await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('invalid-1'))
      .send(basePayload({ type: 'INVALID' }))
      .expect(400);

    await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('invalid-2'))
      .send(basePayload({ creditLimit: '-10' }))
      .expect(400);

    await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('invalid-3'))
      .send(basePayload({ name: '   ' }))
      .expect(422);

    await request(server())
      .post('/api/v1/parties')
      .set(adminHeaders('invalid-4'))
      .send(basePayload({ currentBalance: '10' }))
      .expect(400);
  });

  it('supports filtering, search, and pagination', async () => {
    const parties = [
      {
        code: 'CUS-001',
        type: 'CUSTOMER',
        name: 'Alpha Market',
        phone: '01000000001',
      },
      {
        code: 'SUP-001',
        type: 'SUPPLIER',
        name: 'Beta Supplies',
        phone: '01000000002',
      },
      {
        code: 'BOTH-001',
        type: 'BOTH',
        name: 'Gamma Alpha',
        phone: '01000000003',
      },
      {
        code: 'CUS-002',
        type: 'CUSTOMER',
        name: 'Delta Shop',
        phone: '01000000004',
        isActive: false,
      },
    ];

    for (const [index, payload] of parties.entries()) {
      await request(server())
        .post('/api/v1/parties')
        .set(adminHeaders(`seed-${index}`))
        .send(payload)
        .expect(201);
    }

    const customers = await request(server())
      .get('/api/v1/parties')
      .query({ type: 'CUSTOMER' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord[]>(customers).map((party) => party.code)).toEqual([
      'CUS-001',
      'CUS-002',
    ]);
    expect(apiResponse<PartyRecord[]>(customers).meta.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 2,
      totalPages: 1,
    });

    const inactive = await request(server())
      .get('/api/v1/parties')
      .query({ isActive: 'false' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord[]>(inactive).map((party) => party.code)).toEqual(['CUS-002']);

    const active = await request(server())
      .get('/api/v1/parties')
      .query({ isActive: 'true' })
      .set(adminHeaders())
      .expect(200);
    expect(apiResponse<PartyRecord[]>(active).meta.pagination?.total).toBe(3);

    const searchByName = await request(server())
      .get('/api/v1/parties')
      .query({ search: 'ALPHA' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord[]>(searchByName).map((party) => party.code)).toEqual([
      'CUS-001',
      'BOTH-001',
    ]);

    const searchByCode = await request(server())
      .get('/api/v1/parties')
      .query({ search: 'SUP-001' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord[]>(searchByCode).map((party) => party.code)).toEqual(['SUP-001']);

    const searchByPhone = await request(server())
      .get('/api/v1/parties')
      .query({ search: '01000000003' })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord[]>(searchByPhone).map((party) => party.code)).toEqual(['BOTH-001']);

    const firstPage = await request(server())
      .get('/api/v1/parties')
      .query({ page: 1, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const firstPageData = apiData<PartyRecord[]>(firstPage);
    expect(firstPageData).toHaveLength(2);
    expect(apiResponse<PartyRecord[]>(firstPage).meta.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });

    const secondPage = await request(server())
      .get('/api/v1/parties')
      .query({ page: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    const secondPageData = apiData<PartyRecord[]>(secondPage);
    expect(secondPageData).toHaveLength(2);
    expect(apiResponse<PartyRecord[]>(secondPage).meta.pagination).toEqual({
      page: 2,
      pageSize: 2,
      total: 4,
      totalPages: 2,
    });
    expect(secondPageData.map((party) => party.id)).toEqual(
      expect.not.arrayContaining(firstPageData.map((party) => party.id)),
    );

    const offsetPage = await request(server())
      .get('/api/v1/parties')
      .query({ offset: 2, limit: 2 })
      .set(adminHeaders())
      .expect(200);
    expect(apiData<PartyRecord[]>(offsetPage).map((party) => party.id)).toEqual(
      secondPageData.map((party) => party.id),
    );

    await request(server())
      .get('/api/v1/parties')
      .query({ limit: 0 })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/parties')
      .query({ type: 'UNKNOWN' })
      .set(adminHeaders())
      .expect(400);
    await request(server())
      .get('/api/v1/parties')
      .query({ isActive: 'maybe' })
      .set(adminHeaders())
      .expect(400);
    await request(server()).get('/api/v1/parties').expect(401);
  });
});
