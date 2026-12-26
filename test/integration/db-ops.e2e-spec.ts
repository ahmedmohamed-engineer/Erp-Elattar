import { join } from 'node:path';
import { Client, type QueryResultRow } from 'pg';
import { MigrationRunner } from '../../src/database/migration-runner';
import { APPEND_ONLY_TABLES, quoteIdentifier } from '../../src/database/runtime-privileges';
import { resolveTestAdminDatabaseConfig, resolveTestMigrationDatabaseConfig } from '../db/config';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';

const MIGRATIONS_DIRECTORY = join(__dirname, '../../src/database/migrations');

interface RoleAttributes extends QueryResultRow {
  rolsuper: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
}

interface PrivilegeRow extends QueryResultRow {
  can_select: boolean;
  can_insert: boolean;
  can_update: boolean;
  can_delete: boolean;
  can_truncate: boolean;
}

describe('Database operations hardening (integration)', () => {
  let db: IntegrationDatabase;
  let restored: boolean;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    restored = false;
  });

  afterAll(async () => {
    if (db !== undefined) await db.close();
  });

  it('runs the application as a non-owner role without DDL or schema_migrations access', async () => {
    const identity = await db.query<{ current_user: string } & QueryResultRow>(
      'SELECT current_user',
    );
    expect(identity.rows[0]?.current_user).toBe(db.config.user);

    const attributes = await db.query<RoleAttributes>(
      'SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(attributes.rows[0]).toEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
    });

    const ownership = await db.query<{ database_owner: string; schema_owner: string }>(
      `SELECT pg_get_userbyid(datdba) AS database_owner FROM pg_database WHERE datname = current_database()`,
    );
    expect(ownership.rows[0]?.database_owner).not.toBe(db.config.user);

    const schemaOwner = await db.query<{ owner: string }>(
      `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'public'`,
    );
    expect(schemaOwner.rows[0]?.owner).not.toBe(db.config.user);

    const schemaCreate = await db.query<{ allowed: boolean }>(
      `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS allowed`,
    );
    expect(schemaCreate.rows[0]?.allowed).toBe(false);

    await expect(
      db.query('CREATE TABLE public.runtime_should_not_create (id int)'),
    ).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query('SELECT version FROM schema_migrations')).rejects.toMatchObject({
      code: '42501',
    });

    const migrationRows = await db.query<{ version: string }>(
      'SELECT version FROM public.app_migration_status() ORDER BY version',
    );
    expect(migrationRows.rows).toHaveLength(11);
  });

  it('enforces least-privilege table, sequence, and function grants', async () => {
    for (const table of APPEND_ONLY_TABLES) {
      const privileges = await db.query<PrivilegeRow>(
        `SELECT has_table_privilege(current_user, $1, 'SELECT') AS can_select,
                has_table_privilege(current_user, $1, 'INSERT') AS can_insert,
                has_table_privilege(current_user, $1, 'UPDATE') AS can_update,
                has_table_privilege(current_user, $1, 'DELETE') AS can_delete,
                has_table_privilege(current_user, $1, 'TRUNCATE') AS can_truncate`,
        [`public.${table}`],
      );
      expect(privileges.rows[0]).toEqual({
        can_select: true,
        can_insert: true,
        can_update: false,
        can_delete: false,
        can_truncate: false,
      });
      await expect(db.query(`DELETE FROM public.${table} WHERE false`)).rejects.toMatchObject({
        code: '42501',
      });
    }

    const mutablePrivileges = await db.query<PrivilegeRow>(
      `SELECT has_table_privilege(current_user, 'public.payments', 'SELECT') AS can_select,
              has_table_privilege(current_user, 'public.payments', 'INSERT') AS can_insert,
              has_table_privilege(current_user, 'public.payments', 'UPDATE') AS can_update,
              has_table_privilege(current_user, 'public.payments', 'DELETE') AS can_delete,
              has_table_privilege(current_user, 'public.payments', 'TRUNCATE') AS can_truncate`,
    );
    expect(mutablePrivileges.rows[0]).toEqual({
      can_select: true,
      can_insert: true,
      can_update: true,
      can_delete: true,
      can_truncate: false,
    });

    const schemaMigrationsPrivileges = await db.query<PrivilegeRow>(
      `SELECT has_table_privilege(current_user, 'public.schema_migrations', 'SELECT') AS can_select,
              has_table_privilege(current_user, 'public.schema_migrations', 'INSERT') AS can_insert,
              has_table_privilege(current_user, 'public.schema_migrations', 'UPDATE') AS can_update,
              has_table_privilege(current_user, 'public.schema_migrations', 'DELETE') AS can_delete,
              has_table_privilege(current_user, 'public.schema_migrations', 'TRUNCATE') AS can_truncate`,
    );
    expect(schemaMigrationsPrivileges.rows[0]).toEqual({
      can_select: false,
      can_insert: false,
      can_update: false,
      can_delete: false,
      can_truncate: false,
    });

    const sequence = await db.query<{ can_use: boolean }>(
      `SELECT has_sequence_privilege(current_user, 'public.sales_invoice_doc_no_seq', 'USAGE') AS can_use`,
    );
    expect(sequence.rows[0]?.can_use).toBe(true);

    const functionAccess = await db.query<{
      status_function: boolean;
      trigger_function: boolean;
    }>(
      `SELECT has_function_privilege(current_user, 'public.app_migration_status()', 'EXECUTE') AS status_function,
              has_function_privilege(current_user, 'public.reject_ledger_mutation()', 'EXECUTE') AS trigger_function`,
    );
    expect(functionAccess.rows[0]).toEqual({
      status_function: true,
      trigger_function: false,
    });
  });

  it('rolls back and re-applies the supported migration chain on a disposable database', async () => {
    const adminConfig = resolveTestAdminDatabaseConfig('postgres');
    const migrationConfig = resolveTestMigrationDatabaseConfig();
    const disposableDatabase = `atara_mig_${process.pid}_${Date.now()}_test`;
    const admin = new Client({
      host: adminConfig.host,
      port: adminConfig.port,
      user: adminConfig.user,
      password: adminConfig.password,
      database: adminConfig.database,
      ssl: adminConfig.ssl ? { rejectUnauthorized: false } : undefined,
    });
    await admin.connect();

    try {
      await admin.query(
        `CREATE DATABASE ${quoteIdentifier(disposableDatabase)} OWNER ${quoteIdentifier(migrationConfig.user)}`,
      );
      const migrator = new Client({
        host: migrationConfig.host,
        port: migrationConfig.port,
        user: migrationConfig.user,
        password: migrationConfig.password,
        database: disposableDatabase,
        ssl: migrationConfig.ssl ? { rejectUnauthorized: false } : undefined,
      });
      await migrator.connect();
      try {
        const runner = new MigrationRunner(migrator, MIGRATIONS_DIRECTORY, () => undefined);
        await runner.run();

        const before = await runner.status();
        expect(before).toHaveLength(11);
        expect(before.every((migration) => migration.applied && migration.checksumMatches)).toBe(
          true,
        );

        const rollback = await runner.rollback({ steps: 4 });
        expect(rollback.rolledBack).toEqual([
          '0011_opening_balance_ref_integrity',
          '0010_auth_rbac_hardening',
          '0009_opening_balances',
          '0008_sales_posting_integrity',
        ]);

        const afterRollback = await runner.status();
        expect(
          afterRollback.filter((migration) => migration.applied).map((m) => m.version),
        ).toEqual([
          '0001_enums',
          '0002_tables',
          '0003_indexes',
          '0004_functions',
          '0005_triggers',
          '0006_stock_movement_allocation_index',
          '0007_reversals_adjustments',
        ]);
        const objects = await migrator.query<{
          opening_balances: string | null;
          token_version: string | null;
        }>(
          `SELECT to_regclass('public.opening_balances')::text AS opening_balances,
                  (SELECT column_name FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'users'
                      AND column_name = 'token_version') AS token_version`,
        );
        expect(objects.rows[0]).toEqual({
          opening_balances: null,
          token_version: null,
        });

        await expect(runner.rollback({ steps: 7 })).rejects.toThrow(/no down migration/);
        const unchanged = await runner.status();
        expect(unchanged.filter((migration) => migration.applied)).toHaveLength(7);

        await runner.run();
        const reapplied = await runner.status();
        expect(reapplied).toHaveLength(11);
        expect(reapplied.every((migration) => migration.applied && migration.checksumMatches)).toBe(
          true,
        );
        const reopened = await migrator.query<{
          opening_balances: string | null;
          token_version: string | null;
        }>(
          `SELECT to_regclass('public.opening_balances')::text AS opening_balances,
                  (SELECT column_name FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'users'
                      AND column_name = 'token_version') AS token_version`,
        );
        expect(reopened.rows[0]).toEqual({
          opening_balances: 'opening_balances',
          token_version: 'token_version',
        });
        restored = true;
      } finally {
        await migrator.end();
      }
    } finally {
      await admin.query(
        `DROP DATABASE IF EXISTS ${quoteIdentifier(disposableDatabase)} WITH (FORCE)`,
      );
      await admin.end();
    }

    expect(restored).toBe(true);
  });
});
