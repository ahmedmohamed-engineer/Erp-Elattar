import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  OperationalMetricsService,
  type OperationalMetricsSnapshot,
} from '../../src/common/observability/operational-metrics.service';
import { PostgresTransactionRunner } from '../../src/common/transactions/postgres-transaction-runner';
import { DatabaseService } from '../../src/database/database.service';
import { ReconciliationService } from '../../src/modules/reconciliation/services/reconciliation.service';
import { seedActor, type SeededActor } from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp, signTestJwt } from '../db/test-app';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('Observability (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let actor: SeededActor;
  let reconciliationService: ReconciliationService;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    reconciliationService = app.get(ReconciliationService);
  });

  beforeEach(async () => {
    await db.reset();
    actor = await seedActor(db);
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function server(): Server {
    return app.getHttpServer() as Server;
  }

  it('propagates caller request IDs and generates safe IDs when missing or invalid', async () => {
    const propagated = await request(server())
      .get('/api/v1/health')
      .set('x-request-id', 'caller-request-123')
      .expect(200);
    expect(propagated.headers['x-request-id']).toBe('caller-request-123');

    const generated = await request(server()).get('/api/v1/health').expect(200);
    expect(generated.headers['x-request-id']).toMatch(UUID_PATTERN);

    const invalid = await request(server())
      .get('/api/v1/health')
      .set('x-request-id', 'invalid request id')
      .expect(200);
    expect(invalid.headers['x-request-id']).toMatch(UUID_PATTERN);
    expect(invalid.headers['x-request-id']).not.toBe('invalid request id');

    const unauthorized = await request(server())
      .get('/api/v1/catalog/items/00000000-0000-0000-0000-000000000000')
      .set('x-request-id', 'unauthorized-req-1');
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers['x-request-id']).toBe('unauthorized-req-1');
  });

  it('exposes readiness publicly and admin-only metrics with retry and reconciliation telemetry', async () => {
    const ready = await request(server())
      .get('/api/v1/health/ready')
      .set('x-request-id', 'ready-req-1')
      .expect(200);
    expect(ready.headers['x-request-id']).toBe('ready-req-1');
    expect(ready.body).toMatchObject({
      success: true,
      data: {
        status: 'ready',
        service: 'atara-erp',
        checks: {
          database: { status: 'up' },
          migrations: { status: 'up', expected: 11, applied: 11, pending: 0 },
        },
      },
      error: null,
      meta: { requestId: 'ready-req-1' },
    });

    const cashier = await seedActor(db, { roleCode: 'cashier', username: 'metrics-cashier' });
    await request(server()).get('/api/v1/health/metrics').expect(401);
    await request(server())
      .get('/api/v1/health/metrics')
      .set('x-actor-id', cashier.userId)
      .expect(403);

    const runner = app.get(PostgresTransactionRunner);
    const metricsService = app.get(OperationalMetricsService);
    const transactionBaseline = metricsService.snapshot().transactions;
    let attempts = 0;
    await expect(
      runner.run(() => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(
            Object.assign(new Error('serialization failure'), { code: '40001' }),
          );
        }
        return Promise.resolve('recovered');
      }),
    ).resolves.toBe('recovered');
    expect(metricsService.snapshot().transactions).toMatchObject({
      attempts: transactionBaseline.attempts + 2,
      retries: transactionBaseline.retries + 1,
      exhausted: transactionBaseline.exhausted,
      lastRetryAttempt: 1,
    });

    const report = await reconciliationService.run();
    expect(report.durationMs).toBeGreaterThanOrEqual(0);

    const metrics = await request(server())
      .get('/api/v1/health/metrics')
      .set('x-actor-id', actor.userId)
      .set('x-request-id', 'metrics-req-1')
      .expect(200);
    expect(metrics.headers['x-request-id']).toBe('metrics-req-1');

    const body = metrics.body as {
      success: boolean;
      data: OperationalMetricsSnapshot;
      meta: { requestId?: string };
    };
    expect(body.success).toBe(true);
    expect(body.meta.requestId).toBe('metrics-req-1');
    expect(body.data.transactions).toMatchObject({
      attempts: transactionBaseline.attempts + 3,
      retries: transactionBaseline.retries + 1,
      exhausted: transactionBaseline.exhausted,
      lastRetryAttempt: 1,
    });
    expect(body.data.reconciliation).toMatchObject({
      runs: 1,
      failures: 0,
      lastOk: true,
      lastDurationMs: report.durationMs,
    });
  });

  it('returns 503 from readiness when migration state does not match the running build', async () => {
    const version = '0011_opening_balance_ref_integrity';
    const original = await db.queryAsMigrator<{ checksum: string }>(
      'SELECT checksum FROM schema_migrations WHERE version = $1',
      [version],
    );
    const checksum = original.rows[0]?.checksum;
    if (checksum === undefined) throw new Error('Expected applied migration checksum');

    await db.queryAsMigrator('UPDATE schema_migrations SET checksum = $2 WHERE version = $1', [
      version,
      'incompatible-build-checksum',
    ]);

    try {
      const response = await request(server()).get('/api/v1/health/ready').expect(503);
      expect(response.body).toMatchObject({
        success: true,
        data: {
          status: 'degraded',
          checks: {
            database: { status: 'up' },
            migrations: { status: 'down', expected: 11, applied: 11, pending: 0 },
          },
        },
        error: null,
      });
    } finally {
      await db.queryAsMigrator('UPDATE schema_migrations SET checksum = $2 WHERE version = $1', [
        version,
        checksum,
      ]);
    }
  });

  it('redacts sensitive headers and tokens from operational error logs', async () => {
    const captured: string[] = [];
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => captured.push(String(message)));
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((message: unknown) => captured.push(String(message)));
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((message: unknown) => captured.push(String(message)));

    try {
      const jwt = signTestJwt({ sub: actor.userId });
      const response = await request(server())
        .get('/api/v1/catalog/items/00000000-0000-0000-0000-000000000000')
        .set('authorization', `Bearer ${jwt}`)
        .set('cookie', 'session=super-secret-cookie')
        .set('x-request-id', 'error-log-req-1');

      expect(response.status).toBe(404);
      const combined = captured.join('\n');
      expect(combined).toContain('error-log-req-1');
      expect(combined).toContain('[REDACTED]');
      expect(combined).not.toContain(jwt);
      expect(combined).not.toContain('super-secret-cookie');
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('logs 401 and 403 guard rejections with correlation and redacted credentials', async () => {
    const captured: string[] = [];
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => captured.push(String(message)));
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((message: unknown) => captured.push(String(message)));
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((message: unknown) => captured.push(String(message)));

    function loggedFor(requestId: string): string {
      const matches = captured.filter((line) => line.includes(`"requestId":"${requestId}"`));
      expect(matches).toHaveLength(1);
      return matches[0] ?? '';
    }

    try {
      const itemPath = '/api/v1/catalog/items/00000000-0000-0000-0000-000000000000';

      const unauthorized = await request(server())
        .get(itemPath)
        .set('authorization', 'Bearer rejected-bearer-token')
        .set('cookie', 'session=rejected-cookie')
        .set('x-request-id', 'guard-401-req');
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers['x-request-id']).toBe('guard-401-req');
      expect(unauthorized.body).toMatchObject({
        statusCode: 401,
        message: 'Authentication is required',
        error: 'Unauthorized',
      });

      const unauthorizedLog = loggedFor('guard-401-req');
      expect(unauthorizedLog).not.toContain('rejected-bearer-token');
      expect(unauthorizedLog).not.toContain('rejected-cookie');
      expect(JSON.parse(unauthorizedLog)).toMatchObject({
        event: 'http_request',
        requestId: 'guard-401-req',
        method: 'GET',
        path: itemPath,
        statusCode: 401,
        actorId: null,
        authSource: null,
        errorCode: 'UnauthorizedException',
        reason: 'AUTHENTICATION_REQUIRED',
        headers: {
          authorization: '[REDACTED]',
          cookie: '[REDACTED]',
          'x-request-id': 'guard-401-req',
        },
      });

      const cashier = await seedActor(db, {
        roleCode: 'cashier',
        username: 'forbidden-metrics-cashier',
      });
      const forbiddenRole = await request(server())
        .get('/api/v1/health/metrics')
        .set('x-actor-id', cashier.userId)
        .set('cookie', 'session=forbidden-role-cookie')
        .set('x-request-id', 'guard-403-role-req');
      expect(forbiddenRole.status).toBe(403);
      expect(forbiddenRole.headers['x-request-id']).toBe('guard-403-role-req');
      expect(forbiddenRole.body).toMatchObject({
        statusCode: 403,
        message: 'Insufficient permission for this operation',
        error: 'Forbidden',
      });

      const forbiddenRoleLog = loggedFor('guard-403-role-req');
      expect(forbiddenRoleLog).not.toContain('forbidden-role-cookie');
      expect(JSON.parse(forbiddenRoleLog)).toMatchObject({
        requestId: 'guard-403-role-req',
        method: 'GET',
        path: '/api/v1/health/metrics',
        statusCode: 403,
        actorId: cashier.userId,
        authSource: 'dev_header',
        errorCode: 'ForbiddenException',
        reason: 'INSUFFICIENT_PERMISSION',
        headers: { cookie: '[REDACTED]', 'x-request-id': 'guard-403-role-req' },
      });

      const forbiddenInactive = await request(server())
        .get(itemPath)
        .set('x-actor-id', '00000000-0000-0000-0000-000000000000')
        .set('authorization', 'Basic inactive-credential-secret')
        .set('x-request-id', 'guard-403-inactive-req');
      expect(forbiddenInactive.status).toBe(403);
      expect(forbiddenInactive.headers['x-request-id']).toBe('guard-403-inactive-req');

      const forbiddenInactiveLog = loggedFor('guard-403-inactive-req');
      expect(forbiddenInactiveLog).not.toContain('inactive-credential-secret');
      expect(JSON.parse(forbiddenInactiveLog)).toMatchObject({
        requestId: 'guard-403-inactive-req',
        statusCode: 403,
        actorId: '00000000-0000-0000-0000-000000000000',
        authSource: 'dev_header',
        errorCode: 'ForbiddenException',
        reason: 'ACTOR_INACTIVE',
        headers: { authorization: '[REDACTED]', 'x-request-id': 'guard-403-inactive-req' },
      });
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
