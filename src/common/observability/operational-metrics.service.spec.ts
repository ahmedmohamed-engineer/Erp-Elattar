import { OperationalMetricsService } from './operational-metrics.service';

describe('OperationalMetricsService', () => {
  it('starts empty and records transaction retry telemetry', () => {
    const service = new OperationalMetricsService();
    expect(service.snapshot()).toEqual({
      transactions: {
        attempts: 0,
        retries: 0,
        exhausted: 0,
        lastRetryAt: null,
        lastRetryAttempt: null,
        lastRetryDelayMs: null,
      },
      reconciliation: {
        runs: 0,
        failures: 0,
        lastDurationMs: null,
        maxDurationMs: null,
        lastRunAt: null,
        lastOk: null,
      },
    });

    service.recordTransactionAttempt();
    service.recordTransactionAttempt();
    service.recordTransactionRetry(1, 30);
    service.recordTransactionExhausted();

    expect(service.snapshot().transactions).toMatchObject({
      attempts: 2,
      retries: 1,
      exhausted: 1,
      lastRetryAttempt: 1,
      lastRetryDelayMs: 30,
    });
    expect(service.snapshot().transactions.lastRetryAt).toEqual(expect.any(String));
  });

  it('tracks reconciliation runs, failures, and latency bounds', () => {
    const service = new OperationalMetricsService();

    service.recordReconciliation(12, true);
    service.recordReconciliation(40, false);
    service.recordReconciliation(18, true);

    expect(service.snapshot().reconciliation).toMatchObject({
      runs: 3,
      failures: 1,
      lastDurationMs: 18,
      maxDurationMs: 40,
      lastOk: true,
    });
    expect(service.snapshot().reconciliation.lastRunAt).toEqual(expect.any(String));
  });
});
