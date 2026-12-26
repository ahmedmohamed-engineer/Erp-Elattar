import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PoolClient, QueryResult } from 'pg';
import { MigrationRunner } from './migration-runner';

interface AppliedRow {
  version: string;
  checksum: string;
  applied_at: Date;
}

interface FakeDatabase {
  client: PoolClient;
  applied: AppliedRow[];
  queries: { sql: string; params: unknown[] }[];
  beginCount: () => number;
  setHasOpeningBalances: (value: boolean) => void;
  failDownSql: string | null;
}

function sha256(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

function hashFor(version: string): string {
  return sha256(migrationSql(version).up);
}

function createFakeDatabase(appliedVersions: string[], hasData = false): FakeDatabase {
  let hasOpeningBalances = hasData;
  let failDownSql: string | null = null;
  const applied: AppliedRow[] = appliedVersions.map((version) => ({
    version,
    checksum: hashFor(version),
    applied_at: new Date('2026-01-01T00:00:00.000Z'),
  }));
  const queries: { sql: string; params: unknown[] }[] = [];

  const respond = (rows: unknown[] = [], rowCount: number | null = 0): Promise<QueryResult> =>
    Promise.resolve({ rows, rowCount } as unknown as QueryResult);

  const query = jest.fn((sql: string, params: unknown[] = []): Promise<QueryResult> => {
    queries.push({ sql, params });

    if (failDownSql !== null && sql === failDownSql) {
      return Promise.reject(new Error('down migration failed'));
    }
    if (sql.includes('SELECT pg_advisory_lock') || sql.includes('SELECT pg_advisory_unlock')) {
      return respond();
    }
    if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) {
      return respond();
    }
    if (sql.includes('REVOKE ALL ON TABLE schema_migrations')) {
      return respond();
    }
    if (sql.includes('SELECT version, checksum, applied_at FROM schema_migrations')) {
      return respond([...applied], applied.length);
    }
    if (sql.startsWith('SELECT EXISTS (SELECT 1 FROM opening_balances)')) {
      return respond([{ has_data: hasOpeningBalances }], 1);
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return respond([], null);
    }
    if (sql.startsWith('DELETE FROM schema_migrations WHERE version = $1')) {
      const version = params[0];
      const index = applied.findIndex((row) => row.version === version);
      if (index >= 0) {
        applied.splice(index, 1);
        return respond([], 1);
      }
      return respond();
    }
    return respond();
  });

  return {
    client: { query } as unknown as PoolClient,
    applied,
    queries,
    beginCount: () => queries.filter((entry) => entry.sql === 'BEGIN').length,
    setHasOpeningBalances: (value: boolean) => {
      hasOpeningBalances = value;
    },
    get failDownSql() {
      return failDownSql;
    },
    set failDownSql(value: string | null) {
      failDownSql = value;
    },
  };
}

async function createMigrations(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'atara-migrations-'));
  for (const [name, sql] of Object.entries(files)) {
    await writeFile(join(directory, name), sql);
  }
  return directory;
}

function migrationSql(version: string): { up: string; down: string } {
  return {
    up: `CREATE TABLE ${version} (id integer);\n`,
    down: `DROP TABLE ${version};\n`,
  };
}

describe('MigrationRunner rollback', () => {
  let directory: string | null = null;

  afterEach(async () => {
    if (directory !== null) {
      await rm(directory, { recursive: true, force: true });
      directory = null;
    }
  });

  it('rolls back the latest migration inside a transaction and removes its record', async () => {
    const first = migrationSql('0001_first');
    const second = migrationSql('0002_second');
    directory = await createMigrations({
      '0001_first.sql': first.up,
      '0001_first.down.sql': first.down,
      '0002_second.sql': second.up,
      '0002_second.down.sql': second.down,
    });
    const fake = createFakeDatabase(['0001_first', '0002_second']);
    const runner = new MigrationRunner(fake.client, directory, () => undefined);

    const result = await runner.rollback();

    expect(result.rolledBack).toEqual(['0002_second']);
    expect(fake.applied.map((row) => row.version)).toEqual(['0001_first']);
    const mutatingQueries = fake.queries
      .map((entry) => entry.sql.trim())
      .filter(
        (sql) =>
          !sql.includes('REVOKE ALL ON TABLE schema_migrations') &&
          !sql.includes('pg_advisory_unlock'),
      );
    expect(mutatingQueries.slice(-4)).toEqual([
      'BEGIN',
      second.down.trim(),
      'DELETE FROM schema_migrations WHERE version = $1',
      'COMMIT',
    ]);
  });

  it('rolls back multiple migrations in reverse order', async () => {
    const first = migrationSql('0001_first');
    const second = migrationSql('0002_second');
    directory = await createMigrations({
      '0001_first.sql': first.up,
      '0001_first.down.sql': first.down,
      '0002_second.sql': second.up,
      '0002_second.down.sql': second.down,
    });
    const fake = createFakeDatabase(['0001_first', '0002_second']);
    const runner = new MigrationRunner(fake.client, directory, () => undefined);

    const result = await runner.rollback({ steps: 2 });

    expect(result.rolledBack).toEqual(['0002_second', '0001_first']);
    expect(fake.applied).toEqual([]);
    const downQueries = fake.queries
      .map((entry) => entry.sql.trim())
      .filter((sql) => sql.startsWith('DROP TABLE'));
    expect(downQueries).toEqual([second.down.trim(), first.down.trim()]);
  });

  it('preflights the whole rollback plan before changing the database', async () => {
    const first = migrationSql('0001_first');
    directory = await createMigrations({
      '0001_first.sql': first.up,
      '0001_first.down.sql': first.down,
      '0002_second.sql': 'CREATE TABLE second (id integer);\n',
    });
    const fake = createFakeDatabase(['0001_first', '0002_second']);
    fake.applied[1] = {
      ...fake.applied[1]!,
      checksum: sha256('CREATE TABLE second (id integer);\n'),
    };
    const runner = new MigrationRunner(fake.client, directory, () => undefined);

    await expect(runner.rollback({ steps: 2 })).rejects.toThrow(/no down migration/);
    expect(fake.beginCount()).toBe(0);
    expect(fake.applied.map((row) => row.version)).toEqual(['0001_first', '0002_second']);
  });

  it('rejects checksum mismatches and excessive steps before starting a transaction', async () => {
    const first = migrationSql('0001_first');
    directory = await createMigrations({
      '0001_first.sql': first.up,
      '0001_first.down.sql': first.down,
    });
    const fake = createFakeDatabase(['0001_first']);
    fake.applied[0] = { ...fake.applied[0]!, checksum: 'stale-checksum' };
    const runner = new MigrationRunner(fake.client, directory, () => undefined);

    await expect(runner.rollback()).rejects.toThrow(/checksum mismatch/);
    expect(fake.beginCount()).toBe(0);

    fake.applied[0] = { ...fake.applied[0], checksum: hashFor('0001_first') };
    await expect(runner.rollback({ steps: 2 })).rejects.toThrow(/only 1 migration/);
    expect(fake.beginCount()).toBe(0);
  });

  it('guards destructive opening balance rollback with no partial rollback', async () => {
    const opening = migrationSql('0009_opening_balances');
    directory = await createMigrations({
      '0009_opening_balances.sql': opening.up,
      '0009_opening_balances.down.sql': opening.down,
    });
    const fake = createFakeDatabase(['0009_opening_balances'], true);
    const runner = new MigrationRunner(fake.client, directory, () => undefined);

    await expect(runner.rollback()).rejects.toThrow(/--allow-destructive/);
    expect(fake.beginCount()).toBe(0);
    expect(fake.applied).toHaveLength(1);

    await expect(runner.rollback({ allowDestructive: true })).resolves.toEqual({
      rolledBack: ['0009_opening_balances'],
    });
    expect(fake.applied).toEqual([]);
  });

  it('rolls back the transaction and keeps the record when down SQL fails', async () => {
    const first = migrationSql('0001_first');
    directory = await createMigrations({
      '0001_first.sql': first.up,
      '0001_first.down.sql': 'THROW_FAILURE;\n',
    });
    const fake = createFakeDatabase(['0001_first']);
    fake.failDownSql = 'THROW_FAILURE;\n';
    const runner = new MigrationRunner(fake.client, directory, () => undefined);

    await expect(runner.rollback()).rejects.toThrow('down migration failed');
    expect(fake.applied.map((row) => row.version)).toEqual(['0001_first']);
    const tail = fake.queries
      .map((entry) => entry.sql)
      .filter((sql) => !sql.includes('pg_advisory_unlock'))
      .slice(-3);
    expect(tail).toEqual(['BEGIN', 'THROW_FAILURE;\n', 'ROLLBACK']);
  });
});
