const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  API_PREFIX: 'api/v1',
  DATABASE_HOST: 'localhost',
  DATABASE_PORT: '5432',
  DATABASE_USER: 'atara_app',
  DATABASE_PASSWORD: 'atara_app_pass',
  DATABASE_NAME: 'atara_erp',
  DATABASE_POOL_MAX: '10',
  DATABASE_SSL: 'false',
  DEFAULT_CURRENCY: 'EGP',
  DECIMAL_PRECISION: '18',
  DECIMAL_SCALE: '6',
};

for (const [key, value] of Object.entries(defaults)) {
  process.env[key] ??= value;
}
