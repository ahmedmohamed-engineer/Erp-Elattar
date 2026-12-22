# Atara ERP — Phase 2 Foundation Reference

Authoritative engineering reference for all Phase 2 module work (`feat/phase-2-*` branches).

**Sources of truth** (in priority order): [`ARCHITECTURE.md`](./ARCHITECTURE.md) for engineering rules,
[`../diagrams/SCHEMA_SPEC.md`](../diagrams/SCHEMA_SPEC.md) for the logical/physical schema,
`src/database/migrations/0001_enums.sql` … `0008_sales_posting_integrity.sql` for the implemented schema,
`src/common/` for the shared kernel, and `src/modules/catalog/` as the reference module implementation.

---

## 1. Completed Foundation & Baseline

### 1.1 Phase 1 — Database platform

- Migrations `0001_enums.sql` … `0008_sales_posting_integrity.sql` create the ERD entities plus
  `idempotency_keys`, native PostgreSQL enums, composite/partial indexes, PL/pgSQL functions, and
  triggers. Migrations `0006_stock_movement_allocation_index.sql` through
  `0008_sales_posting_integrity.sql` add stock movement allocation indexing, reversal/adjustment
  integrity, and sales posting guards.
- Append-only ledgers: `stock_movements`, `treasury_transactions`, `audit_logs`
  (`reject_ledger_mutation` rejects `UPDATE`/`DELETE`).
- Materialized balances change only under row locks inside triggers:
  `apply_stock_movement` (`inventory_batches.remaining_qty`) and `apply_treasury_transaction`
  (`financial_accounts.current_balance`).
- Posted documents are immutable (`enforce_posted_document_immutability`,
  `reject_posted_line_mutation`); deferred constraint triggers validate polymorphic references and
  payment allocations at commit.
- `DatabaseService` (`src/database/`): singleton `pg` pool with `query()` and
  `withTransaction(work, options)` implementing `BEGIN` → isolation/read-only settings →
  `COMMIT` / `ROLLBACK` → client release, plus shutdown hooks.
  `DatabaseModule` is `@Global` and exports `DatabaseService` and `DATABASE_POOL`.

### 1.2 Step 2 — Shared kernel (`src/common/`)

- **Transactions** (`transactions/`): contract `IsolationLevel`, `TransactionOptions`
  (`isolationLevel?`, `readOnly?`), `TransactionContext` (`id`, `client: PoolClient`),
  `TransactionRunner.run<T>`, and the `TRANSACTION_RUNNER` token.
  `PostgresTransactionRunner` delegates to `DatabaseService.withTransaction` and propagates the
  `PoolClient`; `TransactionsModule` exports the provider.
- **`DecimalMath`** (`decimal.math.ts`): `decimal.js` configured with precision 34 and
  `ROUND_HALF_UP`; helpers for add/sub/mul/div/round/`toScaledString`/compare/equals/min/max/sum and
  sign checks. Division by zero throws `RangeError`.
- **`UomConversionService`** (`uom/uom-conversion.service.ts`): `convert(qty, factor, 'TO_BASE' |
'FROM_BASE')`; non-positive factor → `UomConversionException`; negative quantity →
  `InvalidQuantityException`.
- **`IdempotencyGuard`** (`idempotency/`): requires the `Idempotency-Key` header
  (`idempotency-key`), otherwise `BadRequestException`. It is header validation only; persistence
  and replay use the `idempotency_keys` table (unique `(scope, key)`, `request_hash`,
  `status IN_PROGRESS|COMPLETED|FAILED`, `response_body`, `completed_at`) claimed in the same
  transaction as the mutation. Nested service transactions reuse that active transaction; failed
  handlers roll back the claim with the mutation, while stale `IN_PROGRESS` leases and legacy
  `FAILED` rows are reclaimed on retry.
- **Domain exceptions** (`exceptions/`): `DomainException` base (`code`, `context`, `toJSON`) with
  `InvalidQuantityException`, `InsufficientStockException`, `InsufficientBalanceException`,
  `UomConversionException`, `ImmutableDocumentException`, `UnbalancedTransactionException`,
  `EntityNotFoundException`, `DuplicateResourceException`, `InvalidReferenceException`,
  `DomainValidationException`.
- **`ApiResponse` envelope** with `ApiResponseFactory.success/error` (`http/api-response.ts`).

### 1.3 Step 3a — CatalogModule

- Completed in PR #5 (`feat(catalog): implement CatalogModule with typed DTOs, transactions, and
unit tests`, merged to `dev`/`main`), and is the reference implementation for later modules.
- Layering: `catalog.controller.ts` (HTTP only, `ApiResponse` envelope, `ParseUUIDPipe`),
  `catalog.service.ts` (invariants, `DecimalMath`, `UomConversionService`, `TransactionRunner`),
  `catalog.repository.ts` (parameterized SQL, optional `PoolClient`, PG error mapping),
  `dto/` (class-validator), `catalog.types.ts` (DB-aligned models), `catalog.module.ts`
  (imports `DatabaseModule` + `TransactionsModule`; exports only `CatalogService`).
- Item creation inserts `items` and the base `item_uoms` row atomically; alternative UoMs require
  the same `dimension`; values are normalized to DB scales (quantity 6, money 4, conversion factor 10).
- Unit tests cover transaction propagation, repository-failure rollback, decimal/UoM rules, and
  domain exceptions.

---

## 2. Non-Negotiable Engineering Invariants

### 2.1 Exact decimal arithmetic

- Every quantity, unit cost, price, balance, and conversion factor is `NUMERIC` in PostgreSQL
  (`numeric(18,6)`, `numeric(18,4)`, `numeric(20,10)`) and `Decimal`/string in TypeScript.
- All arithmetic goes through `DecimalMath`; native JS arithmetic and `Number(...)` on domain
  values are forbidden.
- Repositories map `NUMERIC` to strings; APIs serialize fixed-scale strings, never JS numbers.
- Round only at defined boundaries (line total, allocation, COGS, effective cost) with
  `ROUND_HALF_UP`; never round intermediates early.

### 2.2 Base-UoM normalization

- Every item has exactly one base UoM (`items.base_uom_id`) and exactly one base `item_uoms` row
  (`is_base`, factor 1), guaranteed by a partial unique index and the deferred trigger
  `ensure_item_base_uom`.
- Every persisted stock quantity is expressed in the item's base UoM.
- Conversions are explicit and validated (`UomConversionService`, matching `dimension`); a missing
  or invalid conversion throws `UomConversionException`. Never infer conversions from names.

### 2.3 Atomicity, transaction context, and lock ordering

- Every multi-write use case runs through `TransactionRunner`; posting is all-or-nothing.
- `TransactionContext` (`PoolClient`) is propagated to collaborating repositories/services; no
  nested independent transactions and no duplicated ledger writes.
- Repositories accept an optional `PoolClient`.
- Row locks via `SELECT ... FOR UPDATE` in deterministic order: document headers → parties →
  financial accounts → inventory batches (FEFO order) → roles/users.
  `FOR UPDATE SKIP LOCKED` is forbidden for user-facing allocation.
- Default isolation `READ COMMITTED`; `REPEATABLE READ`/`SERIALIZABLE` only with a documented reason;
  bounded retries (for example 3 attempts with jittered backoff) for transient failures.
- Keep transactions short: no network calls, file I/O, or slow external integrations.

### 2.4 Append-only ledgers and immutability

- `stock_movements`, `treasury_transactions`, and `audit_logs` accept `INSERT`/`SELECT` only;
  corrections are compensating rows linked by `reverses_*_id` (unique partial indexes permit one
  reversal per original).
- Posted documents are never mutated or deleted (except documented derived caches such as
  `paid_amount`); correction means a new reversal/return/adjustment document.
- Ledger rows record `created_by`, `created_at`, source document type/id, and line id where
  applicable.
- Duplicate posting is blocked by ledger unique indexes and idempotency keys.

### 2.5 Strict module boundaries

- Modules: `catalog`, `inventory`, `repacking`, `procurement`, `sales`, `treasury`, `auth`, `audit`.
- No cross-module repository/entity imports and no SQL against another module's tables;
  collaboration happens through exported service interfaces or domain events.
- Shared code lives only in `src/common/`, `src/config/`, and `src/database/`.
- Modules export public services/facades only — never repositories.
- For atomic cross-module flows, the owning module exposes a use case accepting a shared
  `TransactionContext`.

---

## 3. Per-Step Execution & Verification Standard

For every Phase 2 step:

1. **Inspect first** — read the module, the governing schema objects, and the architecture rules;
   summarize findings and wait for confirmation when the step is declared inspection-only.
2. **Keep layers clean** — `Controller` (transport, DTO validation, `ApiResponse` envelope) →
   `Service` (invariants, `DecimalMath`, `TransactionRunner`) → `Repository` (parameterized SQL,
   optional `PoolClient`) + `DTOs`; the module exports only the public service.
3. **Match the schema exactly** — column names, constraints, enums, and unique keys from the
   migrations; map PostgreSQL errors (`23505`, `23503`, `23514`, `55000`, `40001`/`40P01`) to
   appropriate `DomainException` subclasses.
4. **Test** — unit tests for domain math, transaction commit/rollback propagation, and exception
   paths; integration/e2e tests for critical posting flows once a database harness exists.
5. **Run the gate**:
   ```bash
   pnpm format:check && pnpm lint && pnpm typecheck && pnpm test -- --runInBand && pnpm build
   ```
   plus `pnpm test:e2e` where applicable.
6. **Summarize and stop** — report files created/modified and open gaps; do not create a git commit
   without explicit approval.
