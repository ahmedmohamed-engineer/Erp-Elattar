import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';
import { Pool, type PoolClient } from 'pg';
import type { DatabaseConfig } from '../config/configuration';
import type { TransactionOptions } from '../common/transactions/transaction-runner';

@Injectable()
export class DatabaseService implements OnApplicationShutdown, OnModuleDestroy {
  private static instance: DatabaseService | null = null;

  private readonly poolInstance: Pool;
  private closed = false;

  private constructor(config: DatabaseConfig) {
    this.poolInstance = new Pool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.name,
      max: config.poolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      application_name: 'atara-erp',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
    });

    this.poolInstance.on('error', (error: Error) => {
      Logger.error(`Idle PostgreSQL client error: ${error.message}`, error.stack, 'DatabasePool');
    });
  }

  static getInstance(config?: DatabaseConfig): DatabaseService {
    if (DatabaseService.instance !== null) {
      return DatabaseService.instance;
    }

    if (config === undefined) {
      throw new Error(
        'DatabaseService has not been initialized. Provide database configuration on the first getInstance() call.',
      );
    }

    DatabaseService.instance = new DatabaseService(config);
    return DatabaseService.instance;
  }

  static async closeInstance(): Promise<void> {
    const instance = DatabaseService.instance;
    if (instance !== null) {
      await instance.close();
    }
  }

  get pool(): Pool {
    return this.poolInstance;
  }

  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>> {
    return this.poolInstance.query<T>(text, values);
  }

  async withTransaction<T>(
    work: (client: PoolClient) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const client = await this.poolInstance.connect();

    try {
      await client.query('BEGIN');

      if (options.isolationLevel !== undefined) {
        await client.query(`SET TRANSACTION ISOLATION LEVEL ${options.isolationLevel}`);
      }

      if (options.readOnly === true) {
        await client.query('SET TRANSACTION READ ONLY');
      }

      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the original failure.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<void> {
    await this.poolInstance.query('SELECT 1');
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }

    this.closed = true;

    try {
      await this.poolInstance.end();
    } finally {
      if (DatabaseService.instance === this) {
        DatabaseService.instance = null;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.close();
  }
}
