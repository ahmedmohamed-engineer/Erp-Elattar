import { Injectable } from '@nestjs/common';

export interface TransactionMetricsSnapshot {
  attempts: number;
  retries: number;
  exhausted: number;
  lastRetryAt: string | null;
  lastRetryAttempt: number | null;
  lastRetryDelayMs: number | null;
}

export interface ReconciliationMetricsSnapshot {
  runs: number;
  failures: number;
  lastDurationMs: number | null;
  maxDurationMs: number | null;
  lastRunAt: string | null;
  lastOk: boolean | null;
}

export interface OperationalMetricsSnapshot {
  transactions: TransactionMetricsSnapshot;
  reconciliation: ReconciliationMetricsSnapshot;
}

@Injectable()
export class OperationalMetricsService {
  private transactionAttempts = 0;
  private transactionRetries = 0;
  private transactionExhausted = 0;
  private lastRetryAt: string | null = null;
  private lastRetryAttempt: number | null = null;
  private lastRetryDelayMs: number | null = null;

  private reconciliationRuns = 0;
  private reconciliationFailures = 0;
  private lastReconciliationDurationMs: number | null = null;
  private maxReconciliationDurationMs: number | null = null;
  private lastReconciliationAt: string | null = null;
  private lastReconciliationOk: boolean | null = null;

  recordTransactionAttempt(): void {
    this.transactionAttempts += 1;
  }

  recordTransactionRetry(attempt: number, delayMs: number): void {
    this.transactionRetries += 1;
    this.lastRetryAt = new Date().toISOString();
    this.lastRetryAttempt = attempt;
    this.lastRetryDelayMs = delayMs;
  }

  recordTransactionExhausted(): void {
    this.transactionExhausted += 1;
  }

  recordReconciliation(durationMs: number, ok: boolean): void {
    this.reconciliationRuns += 1;
    if (!ok) {
      this.reconciliationFailures += 1;
    }
    this.lastReconciliationDurationMs = durationMs;
    this.maxReconciliationDurationMs =
      this.maxReconciliationDurationMs === null
        ? durationMs
        : Math.max(this.maxReconciliationDurationMs, durationMs);
    this.lastReconciliationAt = new Date().toISOString();
    this.lastReconciliationOk = ok;
  }

  snapshot(): OperationalMetricsSnapshot {
    return {
      transactions: {
        attempts: this.transactionAttempts,
        retries: this.transactionRetries,
        exhausted: this.transactionExhausted,
        lastRetryAt: this.lastRetryAt,
        lastRetryAttempt: this.lastRetryAttempt,
        lastRetryDelayMs: this.lastRetryDelayMs,
      },
      reconciliation: {
        runs: this.reconciliationRuns,
        failures: this.reconciliationFailures,
        lastDurationMs: this.lastReconciliationDurationMs,
        maxDurationMs: this.maxReconciliationDurationMs,
        lastRunAt: this.lastReconciliationAt,
        lastOk: this.lastReconciliationOk,
      },
    };
  }
}
