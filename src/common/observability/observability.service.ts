import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import {
  OperationalMetricsService,
  type OperationalMetricsSnapshot,
} from './operational-metrics.service';

export interface ReadinessDatabaseCheck {
  status: 'up' | 'down';
  latencyMs: number;
}

export interface ReadinessReport {
  status: 'ready' | 'degraded';
  service: 'atara-erp';
  uptimeSeconds: number;
  checks: {
    database: ReadinessDatabaseCheck;
  };
}

@Injectable()
export class ObservabilityService {
  private readonly logger = new Logger('Readiness');

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly metricsService: OperationalMetricsService,
  ) {}

  async readiness(): Promise<ReadinessReport> {
    const startedAt = performance.now();
    let databaseStatus: 'up' | 'down' = 'up';
    try {
      await this.databaseService.ping();
    } catch {
      databaseStatus = 'down';
      this.logger.warn('Database readiness check failed');
    }
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

    return {
      status: databaseStatus === 'up' ? 'ready' : 'degraded',
      service: 'atara-erp',
      uptimeSeconds: Math.floor(process.uptime()),
      checks: {
        database: { status: databaseStatus, latencyMs },
      },
    };
  }

  metrics(): OperationalMetricsSnapshot {
    return this.metricsService.snapshot();
  }
}
