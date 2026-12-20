import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { requireRow, seedActor, seedFinancialAccount, type SeededActor } from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

interface CountRow extends QueryResultRow {
  count: number;
}

interface IdempotencyRow extends QueryResultRow {
  key: string;
  status: string;
  scope: string;
}

const PAYMENTS_PATH = '/api/v1/treasury/payments';

function responseMessage(response: { body: unknown }): string {
  const body = response.body as { message?: unknown };
  return typeof body.message === 'string' ? body.message : '';
}

async function waitForBlockedPaymentInsert(
  db: IntegrationDatabase,
  timeoutMs = 5_000,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const result = await db.query<CountRow>(
      `SELECT count(*)::int AS count
         FROM pg_locks
        WHERE NOT granted AND relation = to_regclass('payments')`,
    );
    if (requireRow(result.rows, 'lock count').count > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for the blocked payment insert');
}

describe('Idempotency and concurrency (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let actor: SeededActor;
  let accountId: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
    accountId = await seedFinancialAccount(db, { code: 'CASH1' });
  });

  afterAll(async () => {
    await app.close();
    await DatabaseService.closeInstance();
    await db.close();
  });

  function paymentBody(amount = '25'): Record<string, string> {
    return {
      direction: 'IN',
      accountId,
      amount,
      createdBy: actor.userId,
      notes: 'idempotency test',
    };
  }

  it('allows only one concurrent request for the same key and replays the completed response', async () => {
    const server = app.getHttpServer() as Server;
    const body = paymentBody();
    const key = 'concurrent-payment-key';
    const locker = await db.pool.connect();

    try {
      await locker.query('BEGIN');
      await locker.query('LOCK TABLE payments IN ACCESS EXCLUSIVE MODE');

      const firstPromise = request(server)
        .post(PAYMENTS_PATH)
        .set('x-actor-id', actor.userId)
        .set('idempotency-key', key)
        .send(body)
        .then((response) => response);

      await waitForBlockedPaymentInsert(db);

      const second = await request(server)
        .post(PAYMENTS_PATH)
        .set('x-actor-id', actor.userId)
        .set('idempotency-key', key)
        .send(body);
      expect(second.status).toBe(409);
      expect(responseMessage(second)).toContain('already in progress');

      await locker.query('ROLLBACK');

      const first = await firstPromise;
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({
        success: true,
        error: null,
        data: { amount: '25.0000', status: 'DRAFT' },
      });

      const replay = await request(server)
        .post(PAYMENTS_PATH)
        .set('x-actor-id', actor.userId)
        .set('idempotency-key', key)
        .send(body);
      expect(replay.status).toBe(201);
      expect(replay.body).toEqual(first.body);

      const paymentCount = await db.query<CountRow>('SELECT count(*)::int AS count FROM payments');
      expect(requireRow(paymentCount.rows, 'payment count').count).toBe(1);

      const keyRow = await db.query<IdempotencyRow>(
        `SELECT key, status, scope
           FROM idempotency_keys
          WHERE key = $1`,
        [key],
      );
      expect(requireRow(keyRow.rows, 'idempotency key')).toMatchObject({
        key,
        status: 'COMPLETED',
        scope: 'TreasuryController.createPayment',
      });
    } finally {
      await locker.query('ROLLBACK').catch(() => undefined);
      locker.release();
    }
  });

  it('rejects reuse of a completed idempotency key with a different request body', async () => {
    const server = app.getHttpServer() as Server;
    const key = 'hash-mismatch-key';

    const first = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .set('idempotency-key', key)
      .send(paymentBody('25'));
    expect(first.status).toBe(201);

    const mismatch = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .set('idempotency-key', key)
      .send(paymentBody('99'));
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toMatchObject({
      success: false,
      data: null,
      error: { code: 'DUPLICATE_RESOURCE' },
    });

    const paymentCount = await db.query<CountRow>('SELECT count(*)::int AS count FROM payments');
    expect(requireRow(paymentCount.rows, 'payment count').count).toBe(1);
  });

  it('records a failed handler as FAILED, blocks same-key retry, and allows a new key to execute', async () => {
    const server = app.getHttpServer() as Server;
    const missingPaymentId = randomUUID();
    const path = `${PAYMENTS_PATH}/${missingPaymentId}/post`;
    const key = 'failed-payment-key';

    const first = await request(server)
      .post(path)
      .set('x-actor-id', actor.userId)
      .set('idempotency-key', key)
      .send({});
    expect(first.status).toBe(404);
    expect(first.body).toMatchObject({
      success: false,
      error: { code: 'ENTITY_NOT_FOUND' },
    });

    const sameKeyRetry = await request(server)
      .post(path)
      .set('x-actor-id', actor.userId)
      .set('idempotency-key', key)
      .send({});
    expect(sameKeyRetry.status).toBe(409);
    expect(responseMessage(sameKeyRetry)).toContain('failed');

    const newKeyRetry = await request(server)
      .post(path)
      .set('x-actor-id', actor.userId)
      .set('idempotency-key', 'failed-payment-key-2')
      .send({});
    expect(newKeyRetry.status).toBe(404);
    expect(newKeyRetry.body).toMatchObject({
      success: false,
      error: { code: 'ENTITY_NOT_FOUND' },
    });

    const rows = await db.query<IdempotencyRow>(
      `SELECT key, status, scope
         FROM idempotency_keys
        WHERE scope = 'TreasuryController.postPayment'
        ORDER BY key`,
    );
    expect(rows.rows).toEqual([
      { key: 'failed-payment-key', status: 'FAILED', scope: 'TreasuryController.postPayment' },
      { key: 'failed-payment-key-2', status: 'FAILED', scope: 'TreasuryController.postPayment' },
    ]);
  });

  it('rejects idempotent routes without an idempotency key', async () => {
    const server = app.getHttpServer() as Server;
    const response = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .send(paymentBody());
    expect(response.status).toBe(400);

    const paymentCount = await db.query<CountRow>('SELECT count(*)::int AS count FROM payments');
    expect(requireRow(paymentCount.rows, 'payment count').count).toBe(0);
  });
});
