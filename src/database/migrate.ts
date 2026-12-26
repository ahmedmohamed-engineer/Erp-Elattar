import 'dotenv/config';
import { join } from 'node:path';
import { Pool } from 'pg';
import { resolveMigrationDatabaseConfig } from './database-env';
import { parseMigrationCommand } from './migration-command';
import { MigrationRunner } from './migration-runner';

async function main(): Promise<void> {
  const command = parseMigrationCommand(process.argv.slice(2));
  const config = resolveMigrationDatabaseConfig();
  const pool = new Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    max: 1,
    connectionTimeoutMillis: 5_000,
    application_name: 'atara-erp-migrations',
    ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const client = await pool.connect();

    try {
      const runner = new MigrationRunner(client, join(__dirname, 'migrations'), (message: string) =>
        console.log(message),
      );

      if (command.command === 'up') {
        await runner.run();
        return;
      }

      if (command.command === 'down') {
        const result = await runner.rollback({
          steps: command.steps,
          allowDestructive: command.allowDestructive,
        });
        if (result.rolledBack.length === 0) {
          console.log('No applied migrations to roll back');
        }
        return;
      }

      const status = await runner.status();

      if (status.length === 0) {
        console.log('No migrations found');
        return;
      }

      for (const migration of status) {
        const state = migration.applied
          ? migration.checksumMatches
            ? 'applied'
            : 'checksum mismatch'
          : 'pending';
        const appliedAt = migration.appliedAt ? ` (${migration.appliedAt.toISOString()})` : '';
        console.log(`${migration.version}: ${state}${appliedAt}`);
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error('Migration command failed:', error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
