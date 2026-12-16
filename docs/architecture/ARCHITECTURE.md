# Atara ERP — Architecture & Engineering Rules

> Authoritative engineering guide for Atara ERP. These rules are non-negotiable: a pull request that violates them must be rejected, regardless of short-term convenience. They protect inventory accuracy, financial integrity, and long-term maintainability.

## 1. System Overview & Repository Layout

Atara ERP is a **NestJS modular monolith** backed by **PostgreSQL**. Each business domain owns its data and exposes a narrow application API. The codebase is organized as:

```text
.
├── .devcontainer/                 # Isolated Node 22 + pnpm + PostgreSQL dev environment
├── .github/                       # CI/CD workflows and PR template
├── docs/
│   ├── architecture/ARCHITECTURE.md
│   └── diagrams/
│       ├── unified.mmd            # Unified domain model (Mermaid)
│       └── erd-1.png              # Entity relationship diagram
├── src/
│   ├── common/                    # Shared kernel: DecimalMath, domain exceptions,
│   │                              # ApiResponse, TransactionRunner contract
│   ├── config/                    # Validated environment configuration
│   ├── database/                  # Database module, migrations/, seeds/
│   ├── modules/
│   │   ├── catalog/               # controllers/ services/ repositories/ dto/ catalog.module.ts
│   │   ├── inventory/             # controllers/ services/ repositories/ dto/ inventory.module.ts
│   │   ├── repacking/             # controllers/ services/ repositories/ dto/ repacking.module.ts
│   │   ├── procurement/           # controllers/ services/ repositories/ dto/ procurement.module.ts
│   │   ├── sales/                 # controllers/ services/ repositories/ dto/ sales.module.ts
│   │   ├── treasury/              # controllers/ services/ repositories/ dto/ treasury.module.ts
│   │   ├── auth/                  # controllers/ services/ repositories/ dto/ auth.module.ts
│   │   └── audit/                 # controllers/ services/ repositories/ dto/ audit.module.ts
│   ├── app.module.ts
│   └── main.ts
├── test/                          # Jest e2e tests
├── Dockerfile                     # Multi-stage production image
└── package.json
```

Reference diagrams:

- [Unified domain model (Mermaid)](../diagrams/unified.mmd)
- ![Entity Relationship Diagram](../diagrams/erd-1.png)

Each domain module follows the same internal shape:

```text
src/modules/<domain>/
├── controllers/       # HTTP transport layer
├── services/          # Application/use-case layer + domain rules
├── repositories/      # Persistence layer (SQL/queries only)
├── dto/               # Request/response DTOs with class-validator
└── <domain>.module.ts # NestJS wiring, imports/exports
```

## 2. Layered Architecture & Module Boundaries

### 2.1 Layer responsibilities

**Controller (`controllers/`) — transport only**

- Defines routes, guards, decorators, and request/response DTOs.
- Validates input via DTOs and `ValidationPipe`; maps HTTP requests into service calls.
- Returns the standard `ApiResponse` envelope (or delegates to an interceptor/filter).
- MUST NOT contain business rules, SQL, repository calls, or direct database access.
- MUST NOT call another module's repository; call its exported service interface instead.

**Service (`services/`) — use cases and domain rules**

- Implements one use case per public method (for example `postPurchaseReceipt`, `allocateFefo`).
- Owns validation, calculations (via `DecimalMath`), invariant checks, and domain exceptions.
- Defines the transaction boundary through `TransactionRunner`; a posting use case is atomic.
- Calls repositories owned by its own module. For cross-module collaboration, calls the owning module's exported service interface or emits a domain event for non-critical side effects.
- MUST NOT accept or return raw HTTP objects or expose persistence query builders to controllers.

**Repository (`repositories/`) — persistence only**

- Owns all SQL/query access for its module's tables and views.
- Uses parameterized queries, explicit column lists, and maps `NUMERIC`/`DECIMAL` values to strings/`Decimal`, never JS `number`.
- Implements locking reads (`SELECT ... FOR UPDATE`), batch lookups (`= ANY($1)`), upserts, and append-only inserts.
- MUST NOT contain business workflow logic, HTTP concerns, or call other modules' repositories.
- When a use case spans domains atomically, the owning module's service executes inside a shared `TransactionRunner` transaction and passes the transaction context to collaborators.

**Module (`<domain>.module.ts`) — explicit wiring**

- Declares controllers, providers (services/repositories), and exports only the public service interfaces/tokens other modules may use.
- Owns its tables and migrations; no other module may read/write them directly.

### 2.2 Strict module boundaries

Modules: `catalog`, `inventory`, `repacking`, `procurement`, `sales`, `treasury`, `auth`, `audit`.

- **No cross-module repository/entity imports and no direct SQL against another module's tables.** Deep relative imports such as `../inventory/repositories/...` from another module are forbidden.
- Cross-module collaboration happens only through:
  1. An exported application service interface of the owning module (NestJS `exports`/`imports`), or
  2. Domain events for eventual/audit side effects (`audit`, projections).
- Shared code lives only in `src/common/`, `src/config/`, and `src/database/`; it must remain free of module-specific business logic.
- Dependencies between modules must be explicit and acyclic in intent.
- `audit` consumes events/entries; it never mutates domain state. `auth` provides identity/permission context; it does not own business data.
- If two modules must commit together atomically (for example repacking consuming inventory and writing stock movements), the owning module exposes a use case that accepts a shared transaction context from `TransactionRunner`; do not open nested independent transactions or duplicate ledger writes.

## 3. Non-Negotiable Financial & Inventory Rules

### 3.1 Zero floating-point math for quantities and money

- **Database:** all quantities, unit costs, prices, balances, and monetary amounts are stored as `NUMERIC`/`DECIMAL` columns with explicit precision and scale (for example `NUMERIC(18, 6)` for quantities and unit costs, `NUMERIC(18, 4)` for money). Never use `FLOAT`, `REAL`, `DOUBLE PRECISION`, `MONEY`, or serial columns for these values.
- **Application code:** all arithmetic on quantities, prices, costs, conversions, and balances MUST use `decimal.js`, centralized through `src/common/decimal.math.ts`. Native JavaScript `number` arithmetic (`+`, `-`, `*`, `/`, `%`) for domain values is forbidden.
- **Boundaries:** parse incoming quantities/money into `Decimal` at the edge; serialize outgoing values as fixed-scale strings (never as JS numbers). `Number(...)` is forbidden for domain values.
- **Rounding:** round only at defined domain boundaries (line totals, tax, allocation) using the configured policy (`ROUND_HALF_UP` via `DecimalMath`). Do not round intermediate values earlier than necessary.
- Add database `CHECK` constraints where practical (for example non-negative on-hand quantity, positive conversion factors) and test boundary rounding cases.

### 3.2 Base UOM normalization

- Every item/SKU has exactly one `base_uom` (for example Grams, Milliliters, Pieces).
- All persisted stock quantities — on-hand balances, `stock_movements`, reservations, repacking inputs/outputs, and FEFO layer quantities — are expressed in `base_uom` only.
- Alternative units (kg, carton, pack, roll) are presentation/purchasing conveniences. Convert to `base_uom` at the boundary using an explicit, validated conversion factor stored in the database (for example via `UomConversionService`).
- Never store mixed units in the same column, and never infer conversions from item names or free text. Missing conversion → throw `UomConversionException`.

### 3.3 Append-only ledgers and post/reverse principles

- `stock_movements` and `treasury_transactions` are **append-only ledgers**. Application roles have `INSERT` and `SELECT` only; `UPDATE` and `DELETE` are revoked/denied. Corrections are made by inserting compensating rows that reference the original movement/transaction.
- Posted documents (invoices, purchase receipts, stock transfers, repacking orders, payments, etc.) are **never mutated or deleted** after posting. Immutable fields and state transitions are enforced in the database where possible (triggers/constraints) and always in the domain layer.
- Any correction to a posted document happens through an explicit reversal, return, or adjustment document that references the original document and its ledger entries. The original remains intact for audit.
- Draft documents may be edited, but `draft → posted` is one-way and occurs atomically with its ledger writes inside one transaction.
- Every ledger row records `created_at`, `created_by`, `source_document_type`, `source_document_id`, and (for corrections) `reverses_movement_id` / `reverses_transaction_id`. Audit writes are also append-only.
- Never recompute historical balances by mutating old ledger rows; derive current balances from the ledger and/or a concurrency-safe materialized balance updated in the same transaction as the ledger insert.

## 4. Transactions, Concurrency & Idempotency

### 4.1 ACID transactions

- Every operation that mutates stock or treasury state MUST run inside a single database transaction through `TransactionRunner` (`src/common/transactions/transaction-runner.ts`). No partial posting is allowed: if any line fails, the entire document rolls back.
- Use `READ COMMITTED` by default; use `REPEATABLE READ`/`SERIALIZABLE` where business invariants require it. Document the chosen isolation level per use case.
- Bound retries for transient deadlock/serialization failures (for example 3 attempts with jittered backoff) and only retry the entire transaction body.
- Keep transactions short: no network calls, file I/O, or slow external integrations inside a transaction.

### 4.2 Row-level locking to prevent race conditions and deadlocks

- **FEFO stock deductions** MUST lock candidate stock layers/balances with `SELECT ... FOR UPDATE` before reading quantities, computing allocation, and writing changes. Never compute availability from an unlocked read and then update.
- **Treasury/account balance updates** MUST lock the affected balance/account row with `SELECT ... FOR UPDATE` before validating sufficiency and writing the new balance.
- **Deterministic lock ordering:** always lock rows in a consistent order — for example `warehouse_id` → `item_id` → `batch/expiry`/`stock_layer_id` → `account_id`. Consistent ordering prevents deadlocks between concurrent postings.
- Lock only the rows needed, and prefer locking the aggregate header/balance row once before locking detail rows. `FOR UPDATE SKIP LOCKED` is allowed only in explicitly designed background workers, never for user-facing stock allocation.
- Document numbering/counters must be concurrency-safe (database sequence or locked counter row). Never generate document numbers with an unlocked `SELECT max(...) + 1`.

### 4.3 Idempotency for critical operations

- Every critical mutation endpoint (posting, payment, reversal, stock adjustment, repacking completion) MUST accept an idempotency key (for example `Idempotency-Key` header or `client_request_id` field) scoped to the operation/tenant.
- Persist the idempotency claim with a unique constraint in the same transaction as the posting. On retry/duplicate submission, return the original result (or current document status) instead of posting twice.
- Ledger tables include unique constraints on `(source_document_type, source_document_id, line_id, movement_type)` where applicable, so duplicate posting attempts fail safely at the database level.
- Webhooks and async jobs must be safe to replay; handlers use the same idempotency mechanism.

## 5. Algorithmic & Database Performance Rules

### 5.1 Composite indexes for FEFO lookups

FEFO allocation queries must be index-driven and match both predicates and ordering. Example baseline index (adapt names to the final schema):

```sql
CREATE INDEX idx_stock_layers_fefo
  ON stock_layers (warehouse_id, item_id, expiry_date ASC NULLS LAST, received_at ASC, id ASC)
  INCLUDE (remaining_qty, unit_cost)
  WHERE remaining_qty > 0;
```

Rules:

- Index columns in the order used by the FEFO query: tenant/warehouse, item, expiry (nulls last), receipt time, and a deterministic tiebreaker (`id`).
- Prefer partial indexes (`WHERE remaining_qty > 0`) to keep hot indexes small.
- Avoid wrapping indexed columns in functions (`DATE(expiry_date)`) or implicit casts that disable index usage.
- Support queries with matching composite indexes: ledger lookups by `(item_id, warehouse_id, created_at DESC)`, document lookups by `(source_document_type, source_document_id)`, and idempotency keys by unique index.
- Validate hot paths with `EXPLAIN (ANALYZE, BUFFERS)` before merging; avoid sequential scans on growing tables.

### 5.2 Batch/Map lookups — avoid N+1

- Never issue a query inside a loop over items, documents, or lines. Collect IDs and fetch in batches using `WHERE id = ANY($1)` / `= ANY($1::uuid[])` or a single aggregate query.
- Hydrate results into `Map<id, Entity>` in the repository/service and join in memory. Return maps/lookup helpers when the caller needs O(1) access.
- Aggregate totals and remaining quantities in SQL (`SUM`, `GROUP BY`) instead of loading all ledger rows and reducing in JS, unless the dataset is explicitly bounded.
- For multi-line postings, insert ledger rows in a single batched `INSERT ... SELECT unnest(...)` or multi-row insert inside the transaction.
- Use keyset pagination (`WHERE (created_at, id) < ($cursor)`) instead of large `OFFSET` scans. Always select explicit columns; avoid `SELECT *`.

### 5.3 Query hygiene

- All SQL is parameterized; string interpolation of user input is forbidden.
- Keep a single connection pool per process (configured via `DATABASE_POOL_MAX`); do not create ad-hoc pools per request.
- Prefer database constraints and unique indexes to enforce invariants (`NUMERIC` checks, append-only ledger uniqueness, idempotency uniqueness).
- Migrations are versioned, reviewed, and reversible; never rewrite append-only history in a migration.

## 6. Quality Gates & Definition of Done

Every change must pass inside the Dev Container and in CI:

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build
```

Before opening a PR, verify:

- Decimal/UoM/ledger/transaction/module-boundary rules above are respected.
- Unit tests cover new domain calculations and edge cases; integration/e2e tests cover critical posting flows and concurrency where relevant.
- Database changes include a migration and appropriate composite/partial indexes.
- `.env.example` and docs are updated when configuration or contracts change.
- See [`CONTRIBUTING.md`](../../CONTRIBUTING.md) for branch flow, Conventional Commits, and PR rules.
