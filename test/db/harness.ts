import { join } from 'node:path';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { MigrationRunner } from '../../src/database/migration-runner';
import {
  assertTestDatabaseName,
  resolveTestDatabaseConfig,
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

export class IntegrationDatabase {
  readonly config: TestDatabaseConfig;
  readonly pool: Pool;

  constructor(config: TestDatabaseConfig) {
    assertTestDatabaseName(config.database);
    this.config = config;
    this.pool = new Pool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      max: config.poolMax,
      connectionTimeoutMillis: 5_000,
      application_name: 'atara-erp-integration-tests',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
    });
  }

  async initialize(): Promise<void> {
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error: unknown) {
      await this.pool.end().catch(() => undefined);
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Unable to connect to test database at ${this.config.host}:${this.config.port} ` +
          `(user=${this.config.user}, database=${this.config.database}): ${detail}. ` +
          'Provide TEST_DATABASE_* variables pointing to an existing *_test PostgreSQL database.',
      );
    }

    try {
      const runner = new MigrationRunner(client, MIGRATIONS_DIRECTORY, () => undefined);
      await runner.run();
    } finally {
      client.release();
    }
  }

  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, [...values]);
  }

  async withClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  }

  async reset(): Promise<void> {
    await this.pool.query(`TRUNCATE TABLE ${TEST_TABLES} RESTART IDENTITY CASCADE`);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function createIntegrationDatabase(): Promise<IntegrationDatabase> {
  const database = new IntegrationDatabase(resolveTestDatabaseConfig());
  await database.initialize();
  return database;
}
