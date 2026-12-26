export interface TestDatabaseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolMax: number;
  ssl: boolean;
}

const TEST_DATABASE_SUFFIX = '_test';

export function assertTestDatabaseName(name: string): void {
  if (!name.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error(
      `Refusing to use database "${name}": integration tests require a database name ending with "${TEST_DATABASE_SUFFIX}"`,
    );
  }
}

export function resolveTestDatabaseConfig(): TestDatabaseConfig {
  const database = process.env.TEST_DATABASE_NAME ?? 'atara_erp_test';
  assertTestDatabaseName(database);

  return {
    host: process.env.TEST_DATABASE_HOST ?? 'localhost',
    port: Number(process.env.TEST_DATABASE_PORT ?? 5432),
    user: process.env.TEST_DATABASE_USER ?? 'atara_app',
    password: process.env.TEST_DATABASE_PASSWORD ?? 'atara_app_pass',
    database,
    poolMax: Number(process.env.TEST_DATABASE_POOL_MAX ?? 8),
    ssl: process.env.TEST_DATABASE_SSL === 'true',
  };
}

export function resolveTestMigrationDatabaseConfig(): TestDatabaseConfig {
  const runtime = resolveTestDatabaseConfig();
  const database = process.env.TEST_MIGRATION_DATABASE_NAME ?? runtime.database;
  assertTestDatabaseName(database);

  return {
    host: process.env.TEST_MIGRATION_DATABASE_HOST ?? runtime.host,
    port: Number(process.env.TEST_MIGRATION_DATABASE_PORT ?? runtime.port),
    user: process.env.TEST_MIGRATION_DATABASE_USER ?? 'atara_migrator',
    password: process.env.TEST_MIGRATION_DATABASE_PASSWORD ?? 'atara_migrator_pass',
    database,
    poolMax: Number(process.env.TEST_MIGRATION_DATABASE_POOL_MAX ?? 2),
    ssl: (process.env.TEST_MIGRATION_DATABASE_SSL ?? String(runtime.ssl)) === 'true',
  };
}

export function resolveTestAdminDatabaseConfig(database = 'postgres'): TestDatabaseConfig {
  const runtime = resolveTestDatabaseConfig();

  return {
    host: process.env.TEST_DATABASE_ADMIN_HOST ?? runtime.host,
    port: Number(process.env.TEST_DATABASE_ADMIN_PORT ?? runtime.port),
    user: process.env.TEST_DATABASE_ADMIN_USER ?? 'atara_user',
    password: process.env.TEST_DATABASE_ADMIN_PASSWORD ?? 'atara_pass',
    database,
    poolMax: 2,
    ssl: (process.env.TEST_DATABASE_ADMIN_SSL ?? String(runtime.ssl)) === 'true',
  };
}
