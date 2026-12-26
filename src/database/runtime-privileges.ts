import type { PoolClient } from 'pg';

export const APPEND_ONLY_TABLES = [
  'audit_logs',
  'opening_balance_party_lines',
  'opening_balance_stock_lines',
  'opening_balance_treasury_lines',
  'payment_allocations',
  'stock_movements',
  'treasury_transactions',
] as const;

const APPEND_ONLY_TABLE_SET = new Set<string>(APPEND_ONLY_TABLES);

export function quoteIdentifier(identifier: string): string {
  if (identifier.length === 0 || identifier.includes('\0')) {
    throw new Error('Invalid SQL identifier');
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}

export async function ensureMigrationStatusFunction(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE OR REPLACE FUNCTION public.app_migration_status()
    RETURNS TABLE(version text, checksum text)
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $$
    BEGIN
      RETURN QUERY EXECUTE
        'SELECT version, checksum FROM public.schema_migrations ORDER BY version';
    END;
    $$
  `);
}

export async function applyRuntimePrivileges(
  client: PoolClient,
  runtimeRole: string,
  schemaName = 'public',
): Promise<void> {
  const schema = quoteIdentifier(schemaName);
  const role = quoteIdentifier(runtimeRole);

  await client.query(`REVOKE ALL ON SCHEMA ${schema} FROM ${role}`);
  await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);

  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM PUBLIC`);
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${role}`);
  await client.query(`GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA ${schema} TO ${role}`);
  await client.query(
    `REVOKE ALL ON TABLE ${schema}.${quoteIdentifier('schema_migrations')} FROM ${role}`,
  );

  const tables = await client.query<{ table_name: string }>(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = $1
        AND table_type = 'BASE TABLE'
        AND table_name <> 'schema_migrations'
        AND NOT (table_name = ANY($2::text[]))
      ORDER BY table_name`,
    [schemaName, [...APPEND_ONLY_TABLE_SET]],
  );
  for (const table of tables.rows) {
    await client.query(
      `GRANT UPDATE, DELETE ON TABLE ${schema}.${quoteIdentifier(table.table_name)} TO ${role}`,
    );
  }

  await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schema} FROM PUBLIC`);
  await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schema} FROM ${role}`);
  await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`);

  await client.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schema} FROM PUBLIC`);
  await client.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schema} FROM ${role}`);
  await client.query(
    `GRANT EXECUTE ON FUNCTION ${schema}.${quoteIdentifier('app_migration_status')}() TO ${role}`,
  );
}
