import 'dotenv/config';
import { Pool, type PoolClient } from 'pg';
import {
  resolveAdminDatabaseConfig,
  resolveMigrationDatabaseConfig,
  resolveRuntimeDatabaseConfig,
} from './database-env';
import {
  applyRuntimePrivileges,
  ensureMigrationStatusFunction,
  quoteIdentifier,
} from './runtime-privileges';

const ROLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const ROLE_ATTRIBUTES = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';

function validateRoleName(name: string, label: string): void {
  if (!ROLE_PATTERN.test(name)) {
    throw new Error(`${label} must be a valid PostgreSQL role name`);
  }
}

async function ensureRole(client: PoolClient, role: string, password: string): Promise<void> {
  const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  const template =
    existing.rowCount === 0
      ? `CREATE ROLE %I WITH ${ROLE_ATTRIBUTES} PASSWORD %L`
      : `ALTER ROLE %I WITH ${ROLE_ATTRIBUTES} PASSWORD %L`;
  const statement = await client.query<{ sql: string }>(
    'SELECT format($1::text, $2::text, $3::text) AS sql',
    [template, role, password],
  );
  const sql = statement.rows[0]?.sql;
  if (sql === undefined) {
    throw new Error(`Failed to construct role statement for ${role}`);
  }
  await client.query(sql);
}

async function transferExistingObjects(
  client: PoolClient,
  owner: string,
  database: string,
): Promise<void> {
  const ownerIdentifier = quoteIdentifier(owner);
  const databaseIdentifier = quoteIdentifier(database);

  await client.query(`ALTER DATABASE ${databaseIdentifier} OWNER TO ${ownerIdentifier}`);
  await client.query(`ALTER SCHEMA public OWNER TO ${ownerIdentifier}`);

  const relations = await client.query<{ relname: string; relkind: string }>(
    `SELECT c.relname, c.relkind
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
        AND pg_get_userbyid(c.relowner) <> $1
        AND (
          c.relkind <> 'S'
          OR NOT EXISTS (
            SELECT 1
              FROM pg_depend d
             WHERE d.classid = 'pg_class'::regclass
               AND d.objid = c.oid
               AND d.refclassid = 'pg_class'::regclass
               AND d.deptype IN ('a', 'i')
          )
        )
      ORDER BY CASE WHEN c.relkind = 'S' THEN 1 ELSE 0 END, c.relkind, c.relname`,
    [owner],
  );
  for (const relation of relations.rows) {
    const qualified = `public.${quoteIdentifier(relation.relname)}`;
    const kind =
      relation.relkind === 'S'
        ? 'SEQUENCE'
        : relation.relkind === 'v'
          ? 'VIEW'
          : relation.relkind === 'm'
            ? 'MATERIALIZED VIEW'
            : 'TABLE';
    await client.query(`ALTER ${kind} ${qualified} OWNER TO ${ownerIdentifier}`);
  }

  const types = await client.query<{ typname: string }>(
    `SELECT t.typname
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public'
        AND t.typtype IN ('e', 'd')
        AND pg_get_userbyid(t.typowner) <> $1
      ORDER BY t.typname`,
    [owner],
  );
  for (const type of types.rows) {
    await client.query(
      `ALTER TYPE public.${quoteIdentifier(type.typname)} OWNER TO ${ownerIdentifier}`,
    );
  }

  const routines = await client.query<{ proname: string; args: string }>(
    `SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind IN ('f', 'p')
        AND pg_get_userbyid(p.proowner) <> $1
      ORDER BY p.proname`,
    [owner],
  );
  for (const routine of routines.rows) {
    await client.query(
      `ALTER ROUTINE public.${quoteIdentifier(routine.proname)}(${routine.args}) OWNER TO ${ownerIdentifier}`,
    );
  }
}

async function provision(): Promise<void> {
  const adminConfig = resolveAdminDatabaseConfig();
  const migrationConfig = resolveMigrationDatabaseConfig();
  const runtimeConfig = resolveRuntimeDatabaseConfig();

  const migratorRole = migrationConfig.user;
  const runtimeRole = runtimeConfig.user;
  validateRoleName(migratorRole, 'MIGRATION_DATABASE_USER');
  validateRoleName(runtimeRole, 'DATABASE_USER');

  if (
    migratorRole === runtimeRole ||
    migratorRole === adminConfig.user ||
    runtimeRole === adminConfig.user
  ) {
    throw new Error('Admin, migration, and runtime database roles must be distinct');
  }

  const pool = new Pool({
    host: adminConfig.host,
    port: adminConfig.port,
    user: adminConfig.user,
    password: adminConfig.password,
    database: adminConfig.database,
    max: 1,
    connectionTimeoutMillis: 5_000,
    application_name: 'atara-erp-role-provisioning',
    ssl: adminConfig.ssl ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const client = await pool.connect();
    try {
      await ensureRole(client, migratorRole, migrationConfig.password);
      await ensureRole(client, runtimeRole, runtimeConfig.password);

      const databaseResult = await client.query<{ database: string }>(
        'SELECT current_database() AS database',
      );
      const database = databaseResult.rows[0]?.database;
      if (database === undefined) {
        throw new Error('Unable to determine target database');
      }

      await transferExistingObjects(client, migratorRole, database);

      await client.query(`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
          version text PRIMARY KEY,
          checksum text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await client.query(
        `ALTER TABLE public.schema_migrations OWNER TO ${quoteIdentifier(migratorRole)}`,
      );

      const migrator = quoteIdentifier(migratorRole);
      const runtime = quoteIdentifier(runtimeRole);
      await client.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} IN SCHEMA public
           GRANT SELECT, INSERT ON TABLES TO ${runtime}`,
      );
      await client.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} IN SCHEMA public
           GRANT USAGE, SELECT ON SEQUENCES TO ${runtime}`,
      );
      await client.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} IN SCHEMA public
           REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`,
      );

      await ensureMigrationStatusFunction(client);
      await client.query(
        `ALTER FUNCTION public.app_migration_status() OWNER TO ${quoteIdentifier(migratorRole)}`,
      );

      await client.query(`REVOKE ALL ON DATABASE ${quoteIdentifier(database)} FROM PUBLIC`);
      await client.query(
        `GRANT CONNECT ON DATABASE ${quoteIdentifier(database)} TO ${migrator}, ${runtime}`,
      );
      await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
      await client.query(`REVOKE ALL ON SCHEMA public FROM ${runtime}`);
      await client.query(`GRANT USAGE ON SCHEMA public TO ${runtime}`);
      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${runtime}`);

      await applyRuntimePrivileges(client, runtimeRole);
      console.log(`Provisioned roles ${migratorRole} and ${runtimeRole} for database ${database}`);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

void provision().catch((error: unknown) => {
  console.error(
    'Role provisioning failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
