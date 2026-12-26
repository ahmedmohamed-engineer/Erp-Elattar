export interface PostgresEnvironmentConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: boolean;
}

function optionalEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  return value;
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = optionalEnv(env, name);
  if (value === undefined) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function parsePort(value: string | undefined, fallback: string): number {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PostgreSQL port: ${value ?? fallback}`);
  }
  return port;
}

export function resolveMigrationDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): PostgresEnvironmentConfig {
  return {
    host:
      optionalEnv(env, 'MIGRATION_DATABASE_HOST') ??
      optionalEnv(env, 'DATABASE_HOST') ??
      'localhost',
    port: parsePort(
      optionalEnv(env, 'MIGRATION_DATABASE_PORT') ?? optionalEnv(env, 'DATABASE_PORT'),
      '5432',
    ),
    user: requiredEnv(env, 'MIGRATION_DATABASE_USER'),
    password: requiredEnv(env, 'MIGRATION_DATABASE_PASSWORD'),
    database:
      optionalEnv(env, 'MIGRATION_DATABASE_NAME') ??
      optionalEnv(env, 'DATABASE_NAME') ??
      'atara_erp',
    ssl:
      (optionalEnv(env, 'MIGRATION_DATABASE_SSL') ??
        optionalEnv(env, 'DATABASE_SSL') ??
        'false') === 'true',
  };
}

export function resolveRuntimeDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): PostgresEnvironmentConfig {
  return {
    host: optionalEnv(env, 'DATABASE_HOST') ?? 'localhost',
    port: parsePort(optionalEnv(env, 'DATABASE_PORT'), '5432'),
    user: requiredEnv(env, 'DATABASE_USER'),
    password: requiredEnv(env, 'DATABASE_PASSWORD'),
    database: optionalEnv(env, 'DATABASE_NAME') ?? 'atara_erp',
    ssl: (optionalEnv(env, 'DATABASE_SSL') ?? 'false') === 'true',
  };
}

export function resolveAdminDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): PostgresEnvironmentConfig {
  return {
    host: optionalEnv(env, 'DATABASE_HOST') ?? 'localhost',
    port: parsePort(optionalEnv(env, 'DATABASE_PORT'), '5432'),
    user: requiredEnv(env, 'DATABASE_ADMIN_USER'),
    password: requiredEnv(env, 'DATABASE_ADMIN_PASSWORD'),
    database: optionalEnv(env, 'DATABASE_NAME') ?? 'atara_erp',
    ssl: (optionalEnv(env, 'DATABASE_SSL') ?? 'false') === 'true',
  };
}
