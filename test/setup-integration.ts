import { assertTestDatabaseName, resolveTestDatabaseConfig } from './db/config';

const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  API_PREFIX: 'api/v1',
  TEST_DATABASE_HOST: 'localhost',
  TEST_DATABASE_PORT: '5432',
  TEST_DATABASE_USER: 'atara_user',
  TEST_DATABASE_PASSWORD: 'atara_pass',
  TEST_DATABASE_NAME: 'atara_erp_test',
  TEST_DATABASE_POOL_MAX: '8',
  TEST_DATABASE_SSL: 'false',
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

process.env.NODE_ENV = 'test';
process.env.DATABASE_HOST = testConfig.host;
process.env.DATABASE_PORT = String(testConfig.port);
process.env.DATABASE_USER = testConfig.user;
process.env.DATABASE_PASSWORD = testConfig.password;
process.env.DATABASE_NAME = testConfig.database;
process.env.DATABASE_SSL = String(testConfig.ssl);
