export interface DatabaseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  name: string;
  poolMax: number;
  ssl: boolean;
}

export interface DomainConfig {
  defaultCurrency: string;
  decimalPrecision: number;
  decimalScale: number;
}

export interface AuthConfig {
  jwtSecret: string | null;
  jwtIssuer: string;
  jwtAudience: string;
  jwtTtlSeconds: number;
}

export interface AppConfiguration {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  apiPrefix: string;
  database: DatabaseConfig;
  domain: DomainConfig;
  auth: AuthConfig;
}

export default function configuration(): AppConfiguration {
  return {
    nodeEnv: (process.env.NODE_ENV ?? 'development') as AppConfiguration['nodeEnv'],
    port: Number(process.env.PORT ?? 3000),
    apiPrefix: process.env.API_PREFIX ?? 'api/v1',
    database: {
      host: process.env.DATABASE_HOST ?? 'db',
      port: Number(process.env.DATABASE_PORT ?? 5432),
      user: process.env.DATABASE_USER ?? 'atara_user',
      password: process.env.DATABASE_PASSWORD ?? 'atara_pass',
      name: process.env.DATABASE_NAME ?? 'atara_erp',
      poolMax: Number(process.env.DATABASE_POOL_MAX ?? 10),
      ssl: process.env.DATABASE_SSL === 'true',
    },
    domain: {
      defaultCurrency: process.env.DEFAULT_CURRENCY ?? 'EGP',
      decimalPrecision: Number(process.env.DECIMAL_PRECISION ?? 18),
      decimalScale: Number(process.env.DECIMAL_SCALE ?? 6),
    },
    auth: {
      jwtSecret: process.env.JWT_SECRET ?? null,
      jwtIssuer: process.env.JWT_ISSUER ?? 'atara-erp',
      jwtAudience: process.env.JWT_AUDIENCE ?? 'atara-erp-api',
      jwtTtlSeconds: Number(process.env.JWT_TTL_SECONDS ?? 28800),
    },
  };
}
