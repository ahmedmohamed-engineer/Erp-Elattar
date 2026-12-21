import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import { computeRequestHash } from '../../src/common/idempotency/request-hash';
import { OperationalMetricsService } from '../../src/common/observability/operational-metrics.service';
import { PostgresTransactionRunner } from '../../src/common/transactions/postgres-transaction-runner';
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
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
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

  it('serializes concurrent requests for the same key and replays the completed response', async () => {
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
        .set('x-actor-roles', 'admin')
        .set('x-actor-roles', 'admin')
        .set('idempotency-key', key)
        .send(body)
        .then((response) => response);

      await waitForBlockedPaymentInsert(db);
      const secondPromise = request(server)
        .post(PAYMENTS_PATH)
        .set('x-actor-id', actor.userId)
        .set('x-actor-roles', 'admin')
        .set('x-actor-roles', 'admin')
        .set('idempotency-key', key)
        .send(body)
        .then((response) => response);

      await locker.query('ROLLBACK');

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(first.body).toMatchObject({
        success: true,
        error: null,
        data: { amount: '25.0000', status: 'DRAFT' },
      });
      expect(second.body).toEqual(first.body);

      const replay = await request(server)
        .post(PAYMENTS_PATH)
        .set('x-actor-id', actor.userId)
        .set('x-actor-roles', 'admin')
        .set('x-actor-roles', 'admin')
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
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(paymentBody('25'));
    expect(first.status).toBe(201);

    const mismatch = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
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

  it('rolls back failed requests and allows the same key to be retried', async () => {
    const server = app.getHttpServer() as Server;
    const missingPaymentId = randomUUID();
    const path = `${PAYMENTS_PATH}/${missingPaymentId}/post`;
    const key = 'failed-payment-key';

    const first = await request(server)
      .post(path)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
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
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send({});
    expect(sameKeyRetry.status).toBe(404);
    expect(sameKeyRetry.body).toMatchObject({
      success: false,
      data: null,
      error: {
        code: 'ENTITY_NOT_FOUND',
        message: `Payment not found: ${missingPaymentId}`,
      },
    });

    const rows = await db.query<IdempotencyRow>(
      `SELECT key, status, scope
         FROM idempotency_keys
        WHERE scope = 'TreasuryController.postPayment'`,
    );
    expect(rows.rows).toEqual([]);
  });

  it('rejects a fresh IN_PROGRESS lease and reclaims a stale one', async () => {
    const server = app.getHttpServer() as Server;
    const body = paymentBody('40');
    const key = 'lease-test-key';
    const hash = computeRequestHash({ method: 'POST', path: PAYMENTS_PATH, body });
    const scope = 'TreasuryController.createPayment';

    await db.query(
      `INSERT INTO idempotency_keys (scope, key, request_hash, status)
       VALUES ($1, $2, $3, 'IN_PROGRESS')`,
      [scope, key, hash],
    );

    const fresh = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(body);
    expect(fresh.status).toBe(409);
    expect(responseMessage(fresh)).toContain('already in progress');

    await db.query(
      `UPDATE idempotency_keys
          SET created_at = now() - interval '10 minutes'
        WHERE scope = $1 AND key = $2`,
      [scope, key],
    );

    const reclaimed = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .set('idempotency-key', key)
      .send(body);
    expect(reclaimed.status).toBe(201);
    expect(reclaimed.body).toMatchObject({
      success: true,
      data: { amount: '40.0000', status: 'DRAFT' },
    });

    const paymentCount = await db.query<CountRow>('SELECT count(*)::int AS count FROM payments');
    expect(requireRow(paymentCount.rows, 'payment count').count).toBe(1);
    const keyRow = await db.query<IdempotencyRow>(
      `SELECT key, status, scope FROM idempotency_keys WHERE scope = $1 AND key = $2`,
      [scope, key],
    );
    expect(requireRow(keyRow.rows, 'idempotency key')).toEqual({
      key,
      status: 'COMPLETED',
      scope,
    });
  });

  it('rejects idempotent routes without an idempotency key', async () => {
    const server = app.getHttpServer() as Server;
    const response = await request(server)
      .post(PAYMENTS_PATH)
      .set('x-actor-id', actor.userId)
      .set('x-actor-roles', 'admin')
      .send(paymentBody());
    expect(response.status).toBe(400);

    const paymentCount = await db.query<CountRow>('SELECT count(*)::int AS count FROM payments');
    expect(requireRow(paymentCount.rows, 'payment count').count).toBe(0);
  });

  it('retries transient top-level transaction failures in a fresh transaction and rolls back the failed attempt', async () => {
    const runner = app.get(PostgresTransactionRunner);
    const metricsService = app.get(OperationalMetricsService);
    const metricsBefore = metricsService.snapshot().transactions;
    let attempts = 0;
    const result = await runner.run(async (tx) => {
      attempts += 1;
      await tx.client.query('INSERT INTO warehouses (code, name_ar) VALUES ($1, $1)', [
        `RETRY-${attempts}`,
      ]);
      if (attempts === 1) {
        throw Object.assign(new Error('serialization failure'), { code: '40001' });
      }
      return tx.id;
    });

    expect(attempts).toBe(2);
    expect(result).toEqual(expect.stringMatching(/^tx-/));
    const rows = await db.query<{ code: string } & QueryResultRow>(
      `SELECT code FROM warehouses WHERE code LIKE 'RETRY-%' ORDER BY code`,
    );
    expect(rows.rows).toEqual([{ code: 'RETRY-2' }]);
    expect(metricsService.snapshot().transactions).toMatchObject({
      attempts: metricsBefore.attempts + 2,
      retries: metricsBefore.retries + 1,
      exhausted: metricsBefore.exhausted,
    });
  });
});
