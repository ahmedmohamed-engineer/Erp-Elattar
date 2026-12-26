import type { PoolClient } from 'pg';
import { loadDownMigration, loadMigrationFiles, type MigrationFile } from './migration-manifest';

const MIGRATION_LOCK_ID = 748_221_930;
const OPENING_BALANCE_MIGRATION = '0009_opening_balances';

interface AppliedMigration {
  version: string;
  checksum: string;
  applied_at: Date;
}

export interface MigrationStatus {
  version: string;
  applied: boolean;
  appliedAt: Date | null;
  checksumMatches: boolean;
}

export interface MigrationRollbackOptions {
  steps?: number;
  allowDestructive?: boolean;
}

export interface MigrationRollbackResult {
  rolledBack: string[];
}

export class MigrationRunner {
  constructor(
    private readonly client: Pick<PoolClient, 'query'>,
    private readonly migrationsDirectory: string,
    private readonly log: (message: string) => void = console.log,
  ) {}

  async run(): Promise<void> {
    await this.acquireLock();

    try {
      await this.ensureMigrationsTable();

      const files = await loadMigrationFiles(this.migrationsDirectory);
      const applied = await this.getAppliedMigrations();
      const appliedByVersion = new Map(applied.map((row) => [row.version, row]));
      const filesByVersion = new Map(files.map((file) => [file.version, file]));

      for (const row of applied) {
        if (!filesByVersion.has(row.version)) {
          throw new Error(`Applied migration ${row.version} is missing from disk`);
        }
      }

      for (const file of files) {
        const existing = appliedByVersion.get(file.version);

        if (existing !== undefined) {
          if (existing.checksum !== file.checksum) {
            throw new Error(
              `Migration ${file.version} has changed since it was applied (checksum mismatch)`,
            );
          }
          continue;
        }

        await this.applyMigration(file);
        this.log(`Applied migration ${file.version}`);
      }

      this.log('Database is up to date');
    } finally {
      await this.releaseLock();
    }
  }

  async rollback(options: MigrationRollbackOptions = {}): Promise<MigrationRollbackResult> {
    const steps = options.steps ?? 1;
    if (!Number.isSafeInteger(steps) || steps < 1) {
      throw new Error('Rollback steps must be a positive integer');
    }

    await this.acquireLock();

    try {
      await this.ensureMigrationsTable();

      const files = await loadMigrationFiles(this.migrationsDirectory);
      const applied = await this.getAppliedMigrations();
      if (steps > applied.length) {
        throw new Error(
          `Cannot roll back ${steps} migration(s); only ${applied.length} migration(s) are applied`,
        );
      }

      const filesByVersion = new Map(files.map((file) => [file.version, file]));
      const selected = applied.slice(-steps).reverse();
      const plan: { version: string; downSql: string }[] = [];

      for (const row of selected) {
        const file = filesByVersion.get(row.version);
        if (file === undefined) {
          throw new Error(`Applied migration ${row.version} is missing from disk`);
        }
        if (row.checksum !== file.checksum) {
          throw new Error(
            `Migration ${row.version} has changed since it was applied (checksum mismatch)`,
          );
        }

        const downSql = await loadDownMigration(this.migrationsDirectory, row.version);
        if (downSql === null) {
          throw new Error(
            `Migration ${row.version} has no down migration and cannot be rolled back`,
          );
        }

        plan.push({ version: row.version, downSql });
      }

      if (
        plan.some((item) => item.version === OPENING_BALANCE_MIGRATION) &&
        options.allowDestructive !== true
      ) {
        const result = await this.client.query<{ has_data: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM opening_balances) AS has_data',
        );
        if (result.rows[0]?.has_data === true) {
          throw new Error(
            'Rolling back 0009_opening_balances would remove opening balance records; ' +
              'pass --allow-destructive to proceed',
          );
        }
      }

      const rolledBack: string[] = [];
      for (const item of plan) {
        await this.rollbackMigration(item.version, item.downSql);
        rolledBack.push(item.version);
        this.log(`Rolled back migration ${item.version}`);
      }

      return { rolledBack };
    } finally {
      await this.releaseLock();
    }
  }

  async status(): Promise<MigrationStatus[]> {
    await this.acquireLock();

    try {
      await this.ensureMigrationsTable();

      const files = await loadMigrationFiles(this.migrationsDirectory);
      const applied = await this.getAppliedMigrations();
      const appliedByVersion = new Map(applied.map((row) => [row.version, row]));

      return files.map((file) => {
        const row = appliedByVersion.get(file.version);
        return {
          version: file.version,
          applied: row !== undefined,
          appliedAt: row?.applied_at ?? null,
          checksumMatches: row === undefined || row.checksum === file.checksum,
        };
      });
    } finally {
      await this.releaseLock();
    }
  }

  private async applyMigration(file: MigrationFile): Promise<void> {
    await this.client.query('BEGIN');

    try {
      await this.client.query(file.sql);
      await this.client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
        file.version,
        file.checksum,
      ]);
      await this.client.query('COMMIT');
    } catch (error) {
      await this.client.query('ROLLBACK');
      throw error;
    }
  }

  private async rollbackMigration(version: string, downSql: string): Promise<void> {
    await this.client.query('BEGIN');

    try {
      await this.client.query(downSql);
      const deleted = await this.client.query('DELETE FROM schema_migrations WHERE version = $1', [
        version,
      ]);
      if (deleted.rowCount !== 1) {
        throw new Error(`Failed to remove applied migration record for ${version}`);
      }
      await this.client.query('COMMIT');
    } catch (error) {
      await this.client.query('ROLLBACK');
      throw error;
    }
  }

  private async ensureMigrationsTable(): Promise<void> {
    await this.client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await this.client.query('REVOKE ALL ON TABLE schema_migrations FROM PUBLIC');
  }

  private async getAppliedMigrations(): Promise<AppliedMigration[]> {
    const result = await this.client.query<AppliedMigration>(
      'SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version',
    );
    return result.rows;
  }

  private async acquireLock(): Promise<void> {
    await this.client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
  }

  private async releaseLock(): Promise<void> {
    await this.client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
  }
}
