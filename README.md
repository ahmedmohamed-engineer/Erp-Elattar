# Atara ERP

Modular monolith ERP built with NestJS, TypeScript, and PostgreSQL. Business invariants use `NUMERIC`/`DECIMAL` + `decimal.js`; stock is stored in base units of measure; ledgers are append-only and protected in application and database layers.

## Local Development

All development runs in the Dev Container with PostgreSQL 17.

```bash
# From the host
docker compose -f .devcontainer/docker-compose.yml up -d --build
```

Then, inside the Dev Container (`/workspace`):

```bash
pnpm install --frozen-lockfile
pnpm db:provision
pnpm db:migrate
pnpm start:dev
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for workflows, quality gates, and Git hooks.

## Database Roles and Migrations

Local credentials in `.env.example` are development defaults only. Never commit real secrets; provide production credentials through your deployment secret manager or CI environment.

| Role                         | Purpose                                                                          | Database access                                                |
| ---------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `DATABASE_ADMIN_USER`        | Bootstrap/provisioning only (example: `atara_user`)                              | Administrative role used by `pnpm db:provision`; not the API.  |
| `MIGRATION_DATABASE_USER`    | Owns the database, schema, and objects; runs migrations (example: `atara_migrator`) | DDL + migration bookkeeping; used by `db:migrate` and tests.   |
| `DATABASE_USER`              | Runtime API role (example: `atara_app`)                                          | DML only: no DDL, no ownership, no `schema_migrations` access. |

Required environment variables:

- Runtime: `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, and optional `DATABASE_SSL`/`DATABASE_POOL_MAX`.
- Migrations: `MIGRATION_DATABASE_USER`, `MIGRATION_DATABASE_PASSWORD`. Host, port, and database default to the `DATABASE_*` values unless `MIGRATION_DATABASE_*` overrides are supplied.
- Provisioning: `DATABASE_ADMIN_USER`, `DATABASE_ADMIN_PASSWORD`, and the runtime/migration variables. Admin, migration, and runtime roles must be distinct.

Deployment order:

1. `pnpm db:provision` — creates/updates roles, transfers object ownership to the migration role, installs default privileges, and creates the migration status function. Safe to re-run.
2. `pnpm db:migrate` — applies pending migrations as the migration role.
3. Start the application as the runtime role and route traffic after `/api/v1/health/ready` succeeds.

Migration commands:

```bash
pnpm db:status
pnpm db:migrate
pnpm db:migrate -- down
pnpm db:migrate -- down --steps=4
pnpm db:migrate -- down --steps=4 --allow-destructive
```

`0001`–`0007` are forward-only. `0008`–`0011` have checked down migrations. Rollback is rejected if checksums do not match or a down file is missing. Rolling back `0009_opening_balances` while opening balance data exists requires explicit `--allow-destructive`.

## Health and Readiness

- `GET /api/v1/health` — liveness; does not require the database.
- `GET /api/v1/health/ready` — readiness; returns `200` only when the database is reachable and applied migrations/checksums match the running build. Otherwise it returns `503` with the failing check (`database` or `migrations`).

The production Docker `HEALTHCHECK` and CD smoke test target `/api/v1/health/ready`.

## Tests

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test -- --runInBand
pnpm test:e2e
pnpm test:integration
pnpm build
```

Unit and E2E suites do not require a database for most tests; E2E boots the Nest application. Integration tests require a PostgreSQL database named `atara_erp_test` whose objects are owned/provisioned by the migration role, plus the runtime/test environment variables used by `test/setup-integration.ts`. CI provisions the roles and test database before running `pnpm test:integration`.

## CI/CD

- **CI** (`Quality Gate`): formatting, lint, typecheck, unit tests, role provisioning + migrations, E2E tests, integration tests against a separate provisioned test database, and build.
- **CD** (`Build Production Image & Smoke Test`): builds the production image, provisions roles and migrates a PostgreSQL service container using one-off image containers, starts the API with runtime credentials only, and verifies `/api/v1/health/ready`.
