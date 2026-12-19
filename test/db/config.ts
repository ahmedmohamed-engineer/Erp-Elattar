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
    user: process.env.TEST_DATABASE_USER ?? 'atara_user',
    password: process.env.TEST_DATABASE_PASSWORD ?? 'atara_pass',
    database,
    poolMax: Number(process.env.TEST_DATABASE_POOL_MAX ?? 8),
    ssl: process.env.TEST_DATABASE_SSL === 'true',
  };
}
