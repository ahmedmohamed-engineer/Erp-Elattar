import { Logger } from '@nestjs/common';
import type { DatabaseService } from '../../database/database.service';
import { ObservabilityService } from './observability.service';
import { OperationalMetricsService } from './operational-metrics.service';

function createService(ping: jest.Mock): {
  service: ObservabilityService;
  metrics: OperationalMetricsService;
} {
  const metrics = new OperationalMetricsService();
  const service = new ObservabilityService({ ping } as unknown as DatabaseService, metrics);
  return { service, metrics };
}

describe('ObservabilityService', () => {
  it('reports ready with database latency and operational metrics', async () => {
    const ping = jest.fn().mockResolvedValue(undefined);
    const { service, metrics } = createService(ping);
    metrics.recordTransactionAttempt();
    metrics.recordReconciliation(7, true);

    const ready = await service.readiness();

    expect(ready).toMatchObject({
      status: 'ready',
      service: 'atara-erp',
      checks: { database: { status: 'up' } },
    });
    expect(ready.uptimeSeconds).toEqual(expect.any(Number));
    expect(ready.checks.database.latencyMs).toEqual(expect.any(Number));
    expect(service.metrics()).toMatchObject({
      transactions: { attempts: 1 },
      reconciliation: { runs: 1, lastDurationMs: 7, lastOk: true },
    });
  });

  it('reports degraded when the database check fails without leaking the error', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const ping = jest.fn().mockRejectedValue(new Error('connection refused: secret-host'));
    const { service } = createService(ping);

    try {
      const ready = await service.readiness();

      expect(ready).toMatchObject({
        status: 'degraded',
        checks: { database: { status: 'down' } },
      });
      expect(JSON.stringify(ready)).not.toContain('secret-host');
      expect(warn).toHaveBeenCalledWith('Database readiness check failed');
    } finally {
      warn.mockRestore();
    }
  });
});
