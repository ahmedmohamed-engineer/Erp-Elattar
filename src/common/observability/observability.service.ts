import { Injectable, Logger } from '@nestjs/common';
import { join } from 'node:path';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../database/database.service';
import { loadMigrationFiles } from '../../database/migration-manifest';
import {
  OperationalMetricsService,
  type OperationalMetricsSnapshot,
} from './operational-metrics.service';

const MIGRATIONS_DIRECTORY = join(__dirname, '../../database/migrations');

export interface ReadinessDatabaseCheck {
  status: 'up' | 'down';
  latencyMs: number;
}

export interface ReadinessMigrationsCheck {
  status: 'up' | 'down';
  latencyMs: number;
  expected: number;
  applied: number;
  pending: number;
}

export interface ReadinessReport {
  status: 'ready' | 'degraded';
  service: 'atara-erp';
  uptimeSeconds: number;
  checks: {
    database: ReadinessDatabaseCheck;
    migrations: ReadinessMigrationsCheck;
  };
}

interface AppliedMigrationRow extends QueryResultRow {
  version: string;
  checksum: string;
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

    let migrations: ReadinessMigrationsCheck = {
      status: 'down',
      latencyMs: 0,
      expected: 0,
      applied: 0,
      pending: 0,
    };
    try {
      const expectedFiles = await loadMigrationFiles(MIGRATIONS_DIRECTORY);
      if (databaseStatus === 'up') {
        const migrationStartedAt = performance.now();
        const result = await this.databaseService.query<AppliedMigrationRow>(
          'SELECT version, checksum FROM public.app_migration_status()',
        );
        const migrationLatencyMs = Math.max(0, Math.round(performance.now() - migrationStartedAt));
        const applied = result.rows;
        const appliedByVersion = new Map(applied.map((row) => [row.version, row.checksum]));
        const expectedByVersion = new Map(
          expectedFiles.map((file) => [file.version, file.checksum]),
        );
        let pending = 0;
        let invalid = false;

        for (const file of expectedFiles) {
          const checksum = appliedByVersion.get(file.version);
          if (checksum === undefined) {
            pending += 1;
          } else if (checksum !== file.checksum) {
            invalid = true;
          }
        }
        for (const row of applied) {
          if (!expectedByVersion.has(row.version)) {
            invalid = true;
          }
        }

        const up = pending === 0 && !invalid && applied.length === expectedFiles.length;
        migrations = {
          status: up ? 'up' : 'down',
          latencyMs: migrationLatencyMs,
          expected: expectedFiles.length,
          applied: applied.length,
          pending,
        };
      } else {
        migrations = {
          ...migrations,
          expected: expectedFiles.length,
          pending: expectedFiles.length,
        };
      }
    } catch {
      this.logger.warn('Migration readiness check failed');
    }

    return {
      status: databaseStatus === 'up' && migrations.status === 'up' ? 'ready' : 'degraded',
      service: 'atara-erp',
      uptimeSeconds: Math.floor(process.uptime()),
      checks: {
        database: { status: databaseStatus, latencyMs },
        migrations,
      },
    };
  }

  metrics(): OperationalMetricsSnapshot {
    return this.metricsService.snapshot();
  }
}
