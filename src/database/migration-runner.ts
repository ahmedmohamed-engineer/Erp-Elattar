import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';

const MIGRATION_LOCK_ID = 748_221_930;

interface MigrationFile {
  version: string;
  checksum: string;
  sql: string;
}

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

export class MigrationRunner {
  constructor(
    private readonly client: PoolClient,
    private readonly migrationsDirectory: string,
    private readonly log: (message: string) => void = console.log,
  ) {}

  async run(): Promise<void> {
    await this.acquireLock();

    try {
      await this.ensureMigrationsTable();

      const files = await this.loadMigrations();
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

  async status(): Promise<MigrationStatus[]> {
    await this.acquireLock();

    try {
      await this.ensureMigrationsTable();

      const files = await this.loadMigrations();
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

  private async ensureMigrationsTable(): Promise<void> {
    await this.client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  private async loadMigrations(): Promise<MigrationFile[]> {
    const names = (await readdir(this.migrationsDirectory))
      .filter((name) => name.endsWith('.sql') && !name.endsWith('.down.sql'))
      .sort((left, right) => left.localeCompare(right));

    return Promise.all(
      names.map(async (name) => {
        const sql = await readFile(join(this.migrationsDirectory, name), 'utf8');

        return {
          version: name.slice(0, -'.sql'.length),
          checksum: createHash('sha256').update(sql).digest('hex'),
          sql,
        };
      }),
    );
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
