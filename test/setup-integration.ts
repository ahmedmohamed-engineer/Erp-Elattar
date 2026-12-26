import {
  assertTestDatabaseName,
  resolveTestDatabaseConfig,
  resolveTestMigrationDatabaseConfig,
} from './db/config';

const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  API_PREFIX: 'api/v1',
  TEST_DATABASE_HOST: 'localhost',
  TEST_DATABASE_PORT: '5432',
  TEST_DATABASE_USER: 'atara_app',
  TEST_DATABASE_PASSWORD: 'atara_app_pass',
  TEST_DATABASE_NAME: 'atara_erp_test',
  TEST_DATABASE_POOL_MAX: '8',
  TEST_DATABASE_SSL: 'false',
  TEST_MIGRATION_DATABASE_USER: 'atara_migrator',
  TEST_MIGRATION_DATABASE_PASSWORD: 'atara_migrator_pass',
  TEST_DATABASE_ADMIN_USER: 'atara_user',
  TEST_DATABASE_ADMIN_PASSWORD: 'atara_pass',
  DATABASE_POOL_MAX: '10',
  DATABASE_SSL: 'false',
  DEFAULT_CURRENCY: 'EGP',
  DECIMAL_PRECISION: '18',
  DECIMAL_SCALE: '6',
  JWT_SECRET: 'integration-test-jwt-secret',
};

for (const [key, value] of Object.entries(defaults)) {
  process.env[key] ??= value;
}

const testConfig = resolveTestDatabaseConfig();
assertTestDatabaseName(testConfig.database);
const migrationConfig = resolveTestMigrationDatabaseConfig();

process.env.NODE_ENV = 'test';
process.env.DATABASE_HOST = testConfig.host;
process.env.DATABASE_PORT = String(testConfig.port);
process.env.DATABASE_USER = testConfig.user;
process.env.DATABASE_PASSWORD = testConfig.password;
process.env.DATABASE_NAME = testConfig.database;
process.env.DATABASE_SSL = String(testConfig.ssl);
process.env.MIGRATION_DATABASE_HOST = migrationConfig.host;
process.env.MIGRATION_DATABASE_PORT = String(migrationConfig.port);
process.env.MIGRATION_DATABASE_USER = migrationConfig.user;
process.env.MIGRATION_DATABASE_PASSWORD = migrationConfig.password;
process.env.MIGRATION_DATABASE_NAME = migrationConfig.database;
process.env.MIGRATION_DATABASE_SSL = String(migrationConfig.ssl);
