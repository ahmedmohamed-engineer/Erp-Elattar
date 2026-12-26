import { join } from 'node:path';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { MigrationRunner } from '../../src/database/migration-runner';
import {
  applyRuntimePrivileges,
  ensureMigrationStatusFunction,
} from '../../src/database/runtime-privileges';
import {
  assertTestDatabaseName,
  resolveTestAdminDatabaseConfig,
  resolveTestDatabaseConfig,
  resolveTestMigrationDatabaseConfig,
  type TestDatabaseConfig,
} from './config';

const MIGRATIONS_DIRECTORY = join(__dirname, '../../src/database/migrations');

const TEST_TABLES = [
  'audit_logs',
  'idempotency_keys',
  'opening_balance_treasury_lines',
  'opening_balance_party_lines',
  'opening_balance_stock_lines',
  'opening_balances',
  'treasury_transactions',
  'payment_allocations',
  'expenses',
  'payments',
  'sales_return_items',
  'sales_returns',
  'sales_invoice_item_batches',
  'sales_invoice_items',
  'sales_invoices',
  'purchase_return_items',
  'purchase_returns',
  'purchase_invoice_items',
  'purchase_invoices',
  'repack_order_lines',
  'repack_orders',
  'stock_transfer_items',
  'stock_transfers',
  'stock_movements',
  'inventory_batches',
  'financial_accounts',
  'parties',
  'item_uoms',
  'items',
  'warehouses',
  'units_of_measure',
  'categories',
  'users',
  'roles',
].join(', ');

function createPool(config: TestDatabaseConfig, applicationName: string): Pool {
  return new Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    max: config.poolMax,
    connectionTimeoutMillis: 5_000,
    application_name: applicationName,
    ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
  });
}

export class IntegrationDatabase {
  readonly config: TestDatabaseConfig;
  readonly pool: Pool;
  private readonly migrationConfig: TestDatabaseConfig;
  private readonly migrationPool: Pool;
  private adminPool: Pool | null = null;

  constructor(config: TestDatabaseConfig) {
    assertTestDatabaseName(config.database);
    this.config = config;
    this.pool = createPool(config, 'atara-erp-integration-tests');
    this.migrationConfig = resolveTestMigrationDatabaseConfig();
    this.migrationPool = createPool(this.migrationConfig, 'atara-erp-integration-migrations');
  }

  async initialize(): Promise<void> {
    let client: PoolClient;
    try {
      client = await this.migrationPool.connect();
    } catch (error: unknown) {
      await this.close();
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Unable to connect to migration database at ${this.migrationConfig.host}:${this.migrationConfig.port} ` +
          `(user=${this.migrationConfig.user}, database=${this.migrationConfig.database}): ${detail}. ` +
          'Provision the database roles and test database before running integration tests.',
      );
    }

    try {
      const runner = new MigrationRunner(client, MIGRATIONS_DIRECTORY, () => undefined);
      await runner.run();
      await ensureMigrationStatusFunction(client);
      await applyRuntimePrivileges(client, this.config.user);
    } finally {
      client.release();
    }

    try {
      const runtimeClient = await this.pool.connect();
      runtimeClient.release();
    } catch (error: unknown) {
      await this.close();
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Unable to connect to test database as runtime role at ${this.config.host}:${this.config.port} ` +
          `(user=${this.config.user}, database=${this.config.database}): ${detail}.`,
      );
    }
  }

  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, [...values]);
  }

  queryAsMigrator<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.migrationPool.query<T>(text, [...values]);
  }

  async withClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  }

  async withMigratorClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.migrationPool.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  }

  async withAdminClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (this.adminPool === null) {
      this.adminPool = createPool(
        resolveTestAdminDatabaseConfig(this.config.database),
        'atara-erp-integration-admin',
      );
    }
    const client = await this.adminPool.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  }

  async reset(): Promise<void> {
    await this.migrationPool.query(`TRUNCATE TABLE ${TEST_TABLES} RESTART IDENTITY CASCADE`);
  }

  async close(): Promise<void> {
    await this.pool.end();
    await this.migrationPool.end();
    if (this.adminPool !== null) {
      await this.adminPool.end();
      this.adminPool = null;
    }
  }
}

export async function createIntegrationDatabase(): Promise<IntegrationDatabase> {
  const database = new IntegrationDatabase(resolveTestDatabaseConfig());
  await database.initialize();
  return database;
}
