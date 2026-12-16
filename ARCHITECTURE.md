# Atara ERP — Architectural Guardrails

These rules are non-negotiable. Any pull request that violates them must be rejected, regardless of short-term convenience. They exist to protect inventory accuracy, financial integrity, and long-term maintainability of the ERP.

## 1. Zero floating-point math for quantities and money

- **Database:** all quantities, unit costs, prices, balances, and monetary amounts are stored as `NUMERIC`/`DECIMAL` columns with explicit precision and scale (for example `NUMERIC(18, 6)` for quantities and unit costs, `NUMERIC(18, 4)` for money). Never use `FLOAT`, `REAL`, `DOUBLE PRECISION`, `MONEY`, or serial.
- **Application code:** all arithmetic on quantities, prices, costs, conversions, and balances MUST use `decimal.js`, centralized through `src/common/decimal.math.ts`. Never use native JavaScript `number` arithmetic (`+`, `-`, `*`, `/`, `%`) for domain values.
- **Boundaries:** parse incoming quantities/money into `Decimal` at the edge; serialize outgoing values as fixed-scale strings (never as JS numbers). `Number(...)` is forbidden for domain values.
- **Rounding:** rounding happens only at defined domain boundaries (for example line totals, tax, allocation), using the configured policy (`ROUND_HALF_UP` via `DecimalMath`). Do not round intermediate values earlier than necessary.

## 2. All stock quantities are stored internally in `base_uom`

- Every item/SKU has exactly one `base_uom` (for example Grams, Milliliters, Pieces).
- All persisted stock quantities — on-hand balances, `stock_movements`, reservation quantities, repacking inputs/outputs, and FEFO layer quantities — are expressed in `base_uom` only.
- Alternative units (kg, carton, pack, roll) are presentation/purchasing conveniences. Convert to `base_uom` at the boundary using an explicit, validated conversion factor stored in the database, for example via `UomConversionService`.
- Never store mixed units in the same column, and never infer a conversion from item names or free text. Missing conversion → throw `UomConversionException`.

## 3. ACID transactions with row-level locking for stock and balances

- Every operation that mutates stock or treasury state MUST run inside a single database transaction through the `TransactionRunner` abstraction (`src/common/transactions/transaction-runner.ts`). No partial posting is allowed: if any line fails, the entire document rolls back.
- **FEFO stock deductions** MUST lock candidate stock layers/balances with `SELECT ... FOR UPDATE` (or `FOR UPDATE SKIP LOCKED` only where explicitly designed) before reading quantities and computing allocations. Never compute availability from an unlocked read and then update.
- **Treasury/account balance updates** MUST lock the affected balance/account row with `SELECT ... FOR UPDATE` before validating sufficiency and writing the new balance.
- **Deterministic lock ordering:** when a transaction touches multiple rows/aggregates, lock them in a consistent order (for example by `item_id`, then `warehouse_id`, then `batch_id`, then `account_id`) to prevent deadlocks. Retry only on transient serialization/deadlock errors with a bounded retry policy.
- Default isolation is `READ COMMITTED`; use `SERIALIZABLE` where business invariants require it. Accounting/document numbering sequences must be concurrency-safe (database sequence or locked counter row).

## 4. Append-only ledgers; posted documents are immutable

- `stock_movements` and `treasury_transactions` are append-only ledgers. Application roles have `INSERT` and `SELECT` only; `UPDATE` and `DELETE` are revoked/denied. Corrections are made by inserting compensating rows that reference the original movement/transaction.
- Posted documents (invoices, purchase receipts, stock transfers, repacking orders, payments, etc.) are **never mutated or deleted** after posting. Immutable fields and state transitions are enforced in the database where possible (triggers/constraints) and always in the domain layer.
- Any correction to a posted document happens through an explicit reversal or return/adjustment document that references the original document and its ledger entries. The original remains intact for audit.
- Draft documents may be edited, but the transition `draft → posted` is one-way and occurs atomically with its ledger writes.
- Every ledger row records `created_at`, `created_by`, `source_document_type`, `source_document_id`, and (for corrections) `reverses_movement_id` / `reverses_transaction_id`. `audit` writes are also append-only.

## 5. Strict module boundaries

The codebase is a modular monolith. Modules under `src/modules/` are: `catalog`, `inventory`, `repacking`, `procurement`, `sales`, `treasury`, `auth`, `audit`.

- Each module owns its tables and repositories. A module MUST NOT import another module's repository, entity, or query service directly or issue SQL against another module's tables.
- Cross-module collaboration happens only through the owning module's exported **application service interfaces** (public API), and ideally via domain events for side effects (`audit`, notifications, projections).
- Shared kernel code lives in `src/common/` and `src/config/` only; it must remain free of module-specific business logic.
- Dependencies between modules must be explicit in NestJS `imports`/`exports` and acyclic in intent. If two modules need to coordinate atomically (for example repacking consuming inventory and writing movements), the owning module exposes a use case that executes inside a shared `TransactionRunner` transaction passed by the caller.
- No cross-module direct database tampering, no shared mutable tables, no reaching into another module's folder via deep relative imports. Enforce with ESLint `import/no-restricted-paths` or equivalent rules as the codebase grows.
- `audit` receives events/entries from other modules; it does not mutate their state. `auth` provides identity/permission context; it does not own business data.
