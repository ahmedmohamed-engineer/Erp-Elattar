import 'dotenv/config';
import { join } from 'node:path';
import { Pool } from 'pg';
import { MigrationRunner } from './migration-runner';

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'up';

  if (command !== 'up' && command !== 'status') {
    throw new Error(`Unknown migration command: ${command}. Use "up" or "status".`);
  }

  const pool = new Pool({
    host: process.env.DATABASE_HOST ?? 'localhost',
    port: Number(process.env.DATABASE_PORT ?? 5432),
    user: process.env.DATABASE_USER ?? 'atara_user',
    password: process.env.DATABASE_PASSWORD ?? 'atara_pass',
    database: process.env.DATABASE_NAME ?? 'atara_erp',
    max: 1,
    connectionTimeoutMillis: 5_000,
    application_name: 'atara-erp-migrations',
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const client = await pool.connect();

    try {
      const runner = new MigrationRunner(client, join(__dirname, 'migrations'), (message: string) =>
        console.log(message),
      );

      if (command === 'up') {
        await runner.run();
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
