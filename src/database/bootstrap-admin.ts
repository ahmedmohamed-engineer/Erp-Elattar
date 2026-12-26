import 'dotenv/config';
import { Pool } from 'pg';
import { hashPassword } from '../modules/auth/services/password.service';
import { resolveRuntimeDatabaseConfig } from './database-env';

const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;

async function main(): Promise<void> {
  const username = (process.env.BOOTSTRAP_ADMIN_USERNAME ?? '').trim();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  const fullName = (process.env.BOOTSTRAP_ADMIN_FULL_NAME ?? 'System Administrator').trim();

  if (!USERNAME_PATTERN.test(username)) {
    throw new Error(
      'BOOTSTRAP_ADMIN_USERNAME must be 3-64 characters of letters, digits, dot, underscore or dash.',
    );
  }
  if (password.length < 12 || password.length > 128) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be between 12 and 128 characters.');
  }
  if (fullName === '') {
    throw new Error('BOOTSTRAP_ADMIN_FULL_NAME must not be blank.');
  }

  const passwordHash = await hashPassword(password);
  const databaseConfig = resolveRuntimeDatabaseConfig();
  const pool = new Pool({
    host: databaseConfig.host,
    port: databaseConfig.port,
    user: databaseConfig.user,
    password: databaseConfig.password,
    database: databaseConfig.database,
    max: 1,
    connectionTimeoutMillis: 5_000,
    ssl: databaseConfig.ssl ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const role = await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'admin'`);
      const adminRole = role.rows[0];
      if (adminRole === undefined) {
        throw new Error('Default admin role is missing. Run migrations before bootstrapping.');
      }
      const existing = await client.query(`SELECT 1 FROM users WHERE lower(username) = lower($1)`, [
        username,
      ]);
      if (existing.rowCount !== 0) {
        throw new Error(`A user with username '${username}' already exists.`);
      }
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (role_id, username, password_hash, full_name)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [adminRole.id, username, passwordHash, fullName],
      );
      const user = inserted.rows[0];
      if (user === undefined) {
        throw new Error('Failed to create bootstrap administrator.');
      }
      await client.query(
        `INSERT INTO audit_logs (entity_type, entity_id, action, user_id, new_values)
         VALUES ('user', $1, 'USER_CREATED', $1, $2::jsonb)`,
        [user.id, JSON.stringify({ username, fullName, roleId: adminRole.id, bootstrap: true })],
      );
      await client.query('COMMIT');
      console.log(`Bootstrap administrator '${username}' created.`);
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error('Bootstrap failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
