import { Logger } from '@nestjs/common';
import { join } from 'node:path';
import type { DatabaseService } from '../../database/database.service';
import { loadMigrationFiles } from '../../database/migration-manifest';
import { ObservabilityService } from './observability.service';
import { OperationalMetricsService } from './operational-metrics.service';

const MIGRATIONS_DIRECTORY = join(__dirname, '../../database/migrations');

function createService(
  query: jest.Mock,
  ping: jest.Mock,
): {
  service: ObservabilityService;
  metrics: OperationalMetricsService;
} {
  const metrics = new OperationalMetricsService();
  const service = new ObservabilityService({ ping, query } as unknown as DatabaseService, metrics);
  return { service, metrics };
}

async function appliedRows(): Promise<{ version: string; checksum: string }[]> {
  const files = await loadMigrationFiles(MIGRATIONS_DIRECTORY);
  return files.map((file) => ({ version: file.version, checksum: file.checksum }));
}

describe('ObservabilityService', () => {
  it('reports ready with database, migration, and operational telemetry', async () => {
    const files = await loadMigrationFiles(MIGRATIONS_DIRECTORY);
    const ping = jest.fn().mockResolvedValue(undefined);
    const query = jest.fn().mockResolvedValue({
      rows: files.map((file) => ({ version: file.version, checksum: file.checksum })),
      rowCount: files.length,
    });
    const { service, metrics } = createService(query, ping);
    metrics.recordTransactionAttempt();
    metrics.recordReconciliation(7, true);

    const ready = await service.readiness();

    expect(ready).toMatchObject({
      status: 'ready',
      service: 'atara-erp',
      checks: {
        database: { status: 'up' },
        migrations: {
          status: 'up',
          expected: files.length,
          applied: files.length,
          pending: 0,
        },
      },
    });
    expect(ready.uptimeSeconds).toEqual(expect.any(Number));
    expect(ready.checks.database.latencyMs).toEqual(expect.any(Number));
    expect(ready.checks.migrations.latencyMs).toEqual(expect.any(Number));
    expect(query).toHaveBeenCalledWith(
      'SELECT version, checksum FROM public.app_migration_status()',
    );
    expect(service.metrics()).toMatchObject({
      transactions: { attempts: 1 },
      reconciliation: { runs: 1, lastDurationMs: 7, lastOk: true },
    });
  });

  it('reports degraded without querying migrations when the database check fails', async () => {
    const files = await loadMigrationFiles(MIGRATIONS_DIRECTORY);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const ping = jest.fn().mockRejectedValue(new Error('connection refused: secret-host'));
    const query = jest.fn();
    const { service } = createService(query, ping);

    try {
      const ready = await service.readiness();

      expect(ready).toMatchObject({
        status: 'degraded',
        checks: {
          database: { status: 'down' },
          migrations: { status: 'down', expected: files.length, pending: files.length },
        },
      });
      expect(JSON.stringify(ready)).not.toContain('secret-host');
      expect(query).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('Database readiness check failed');
    } finally {
      warn.mockRestore();
    }
  });

  it('reports degraded when applied migrations are missing', async () => {
    const rows = await appliedRows();
    const ping = jest.fn().mockResolvedValue(undefined);
    const query = jest.fn().mockResolvedValue({ rows: rows.slice(1), rowCount: rows.length - 1 });
    const { service } = createService(query, ping);

    const ready = await service.readiness();

    expect(ready).toMatchObject({
      status: 'degraded',
      checks: {
        database: { status: 'up' },
        migrations: {
          status: 'down',
          expected: rows.length,
          applied: rows.length - 1,
          pending: 1,
        },
      },
    });
  });

  it('reports degraded when checksums mismatch or unexpected migrations are applied', async () => {
    const rows = await appliedRows();
    const ping = jest.fn().mockResolvedValue(undefined);
    const tampered = rows.map((row, index) =>
      index === 0 ? { ...row, checksum: 'tampered' } : row,
    );
    const first = createService(
      jest.fn().mockResolvedValue({ rows: tampered, rowCount: tampered.length }),
      ping,
    ).service;

    await expect(first.readiness()).resolves.toMatchObject({
      status: 'degraded',
      checks: { migrations: { status: 'down', pending: 0 } },
    });

    const withExtra = [...rows, { version: '9999_unknown', checksum: 'extra' }];
    const second = createService(
      jest.fn().mockResolvedValue({ rows: withExtra, rowCount: withExtra.length }),
      ping,
    ).service;

    await expect(second.readiness()).resolves.toMatchObject({
      status: 'degraded',
      checks: {
        migrations: { status: 'down', expected: rows.length, applied: rows.length + 1 },
      },
    });
  });

  it('reports degraded without leaking migration check errors', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const ping = jest.fn().mockResolvedValue(undefined);
    const query = jest.fn().mockRejectedValue(new Error('permission denied for secret_table'));
    const { service } = createService(query, ping);

    try {
      const ready = await service.readiness();

      expect(ready).toMatchObject({
        status: 'degraded',
        checks: { migrations: { status: 'down' } },
      });
      expect(JSON.stringify(ready)).not.toContain('secret_table');
      expect(warn).toHaveBeenCalledWith('Migration readiness check failed');
    } finally {
      warn.mockRestore();
    }
  });
});
