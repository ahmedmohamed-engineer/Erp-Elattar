# Atara ERP — Database Schema Specification

- **Status:** Implemented through migration `0008_sales_posting_integrity.sql`
- **Scope:** Phase 1 logical/physical schema for the 29 entities in `erd-1.png` and `unified.mmd`, plus reversal, stock-adjustment, and sales posting-integrity extensions
- **Database:** PostgreSQL 15+
- **Authority:** This document plus [`../architecture/ARCHITECTURE.md`](../architecture/ARCHITECTURE.md). When this document and the diagrams disagree, the diagram is the current logical model and this document records the required resolution.

> Migrations `0001`–`0008` implement this specification. Fields marked **“Add”** are present in the migration chain; migration `0007` adds payment/expense/allocation reversal links and the auditable stock-adjustment flow, and migration `0008` limits sales posting allocation validation to `STOCKED` lines.

---

## 1. Summary

The model contains 29 tables across seven domains:

| Domain                 | Tables                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog                | `categories`, `units_of_measure`, `items`, `item_uoms`                                                                                 |
| Inventory              | `warehouses`, `inventory_batches`, `stock_movements`, `stock_transfers`, `stock_transfer_items`, `repack_orders`, `repack_order_lines` |
| Partners & Procurement | `parties`, `purchase_invoices`, `purchase_invoice_items`, `purchase_returns`, `purchase_return_items`                                  |
| Sales                  | `sales_invoices`, `sales_invoice_items`, `sales_invoice_item_batches`, `sales_returns`, `sales_return_items`                           |
| Treasury               | `financial_accounts`, `payments`, `payment_allocations`, `expenses`, `treasury_transactions`                                           |
| Auth                   | `roles`, `users`                                                                                                                       |
| Audit                  | `audit_logs`                                                                                                                           |

The central design is a **batch/layer inventory ledger** with **append-only movement, treasury, and allocation ledgers**, **immutable posted documents**, **base-UoM-normalized quantities**, **FEFO allocation**, and **one-for-one reversal documents**. The principal schema gaps are missing timestamps, missing reversal references, an under-constrained polymorphic payment allocation, missing base-UoM guarantees, and missing idempotency storage; the migration chain closes them, with the reversal and adjustment extensions completed in migration `0007`.

---

## 2. Sources and Method

The following sources were cross-checked table by table:

1. `docs/diagrams/erd-1.png` — visual ERD, inspected at native resolution and in crops.
2. `docs/diagrams/unified.mmd` — Mermaid logical model.
3. `docs/architecture/ARCHITECTURE.md` — financial, inventory, transaction, and quality rules.

Result: all 29 entities, their columns, and their relationships are present in both diagrams. No table or column exists in one diagram and not the other. The ERD leaves nullability, enum values, indexes, and several integrity rules open; those are specified here.

`ARCHITECTURE.md` uses `stock_layers` in its FEFO example. **`inventory_batches` is the concrete stock-layer table in this schema.** The term “layer” below means one `inventory_batches` row.

---

## 3. Global Conventions

| Concern             | Rule                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary keys        | `uuid` with `DEFAULT gen_random_uuid()` for entity tables; `bigint GENERATED ALWAYS AS IDENTITY` for ledgers (`stock_movements`, `treasury_transactions`, `audit_logs`).                                        |
| Business codes      | `code`/`sku`/`doc_no` are `varchar` with unique constraints. Trim and reject empty values. Use case-insensitive comparison for codes where practical (`citext` or a normalized uppercase value).                |
| Names               | `name_ar` is required for masters that have it; `name_en` is optional unless noted. Store human-entered text, not derived values.                                                                               |
| Timestamps          | `created_at timestamptz NOT NULL DEFAULT now()`; `updated_at timestamptz NOT NULL DEFAULT now()` on mutable masters/drafts. Use `posted_at timestamptz` on posted documents. Ledger rows use `created_at` only. |
| Actor               | `created_by uuid NOT NULL` on business documents and ledgers, referencing `users.id`. `updated_by` is optional for drafts.                                                                                      |
| Money               | `numeric(18,4)`. Never `float`, `real`, `double precision`, or `money`.                                                                                                                                         |
| Quantities          | `numeric(18,6)` in base UoM. Never floating point.                                                                                                                                                              |
| Unit costs          | `numeric(18,6)` in base UoM.                                                                                                                                                                                    |
| Conversion factors  | `numeric(20,10)`, strictly positive.                                                                                                                                                                            |
| Percentages / rates | `numeric(7,4)` when introduced later; not present in Phase 1.                                                                                                                                                   |
| Currency            | Single currency, `EGP`, Phase 1. Store `currency char(3) NOT NULL DEFAULT 'EGP'` only on `financial_accounts`; all amounts are implicitly EGP elsewhere.                                                        |
| Booleans            | `NOT NULL DEFAULT true` for `is_active`; no nullable flags.                                                                                                                                                     |
| Enums               | Implement as native PostgreSQL enums **or** `varchar(32) + CHECK`; the value domains in §7 are binding. Do not store free text for enum columns.                                                                |
| Foreign keys        | `ON UPDATE RESTRICT`; `ON DELETE RESTRICT` for business data. No cascading deletion of posted documents or ledger rows.                                                                                         |
| Deletion            | Master data is deactivated, not deleted, when referenced. Draft documents may be deleted; posted documents and ledger rows are never deleted.                                                                   |
| Soft delete         | No `deleted_at`. Use `is_active` for masters and append-only reversal rows for posted data.                                                                                                                     |
| Tenancy             | Single-tenant Phase 1. No `tenant_id` in the ERD; do not add it implicitly.                                                                                                                                     |
| Naming              | `snake_case`; tables plural; columns singular; FK columns end in `_id`.                                                                                                                                         |
| SQL                 | Parameterized only. No `SELECT *`. No dynamic SQL in normal application paths.                                                                                                                                  |

### 3.1 Shared “Add” columns

Unless a table already has them, the migration should add:

```text
created_at   timestamptz NOT NULL DEFAULT now()
updated_at   timestamptz NOT NULL DEFAULT now()
```

and, for posting documents:

```text
posted_at    timestamptz NULL
```

`updated_at` must be maintained explicitly by the repository/trigger. Posted rows must reject changes to business fields after `posted_at` is set.

---

## 4. Domain Model and Cardinalities

### 4.1 Catalog

- A category may have a parent category; a category has zero or more children.
- A category has zero or more items; every item has exactly one category.
- A unit of measure may be the base UoM of many items and may be used by many item-specific UoMs.
- An item has one or more `item_uoms`, exactly one of which is its base UoM row.

### 4.2 Inventory

- A warehouse has many inventory batches, stock movements, transfers, and repack orders.
- An item has many inventory batches and many stock movements.
- A batch has many stock movements.
- A stock transfer has one source warehouse and one destination warehouse; each line references one source batch and optionally a destination batch.
- A repack order belongs to one warehouse and has many input/output lines; each line references an item, a batch (with the output-batch exception in §9.4), and a UoM.

### 4.3 Procurement

- A party may be a supplier and may have many purchase invoices.
- A purchase invoice belongs to one supplier and one warehouse and has many lines.
- A purchase invoice may have many purchase returns.
- A purchase return belongs to one purchase invoice and has many lines; each return line references one original purchase-invoice line and one batch.

### 4.4 Sales

- A party may be a customer and may have many sales invoices. `customer_id` is optional for walk-in sales.
- A sales invoice belongs to one warehouse and has many lines.
- Each sales line may consume multiple batches through `sales_invoice_item_batches`.
- A sales invoice may have many sales returns; each return line references one original item-batch allocation.

### 4.5 Treasury

- A financial account has many payments, expenses, and treasury transactions.
- A payment belongs to an account and optionally a party, and has many allocations.
- An allocation points polymorphically to either a sales invoice or a purchase invoice.
- An expense belongs to one account and is operational only; it is never capitalized into inventory.

### 4.6 Auth and Audit

- A role has many users; a user has exactly one role.
- Audit rows optionally identify a user and are append-only.

---

## 5. Entity Catalogue

The **“ERD”** column set is retained. **“Add”** rows are required by this specification even though they are not drawn in the ERD.

### 5.1 `categories`

| Column               | Type         | Null | Notes                                                       |
| -------------------- | ------------ | ---: | ----------------------------------------------------------- |
| `id`                 | uuid         |   no | PK, default `gen_random_uuid()`                             |
| `parent_id`          | uuid         |  yes | FK `categories.id`; `ON DELETE RESTRICT`; not equal to `id` |
| `code`               | varchar(32)  |   no | Unique; trimmed; non-empty                                  |
| `name_ar`            | varchar(200) |   no |                                                             |
| `name_en`            | varchar(200) |  yes |                                                             |
| `is_active`          | boolean      |   no | Default `true`                                              |
| **Add** `created_at` | timestamptz  |   no |                                                             |
| **Add** `updated_at` | timestamptz  |   no |                                                             |

Rules:

- Reject self-parenting and cycles (service + recursive trigger/function).
- A category with active children or items cannot be hard-deleted; deactivate instead.
- Index `parent_id`; partial index on `is_active = true`.

### 5.2 `units_of_measure`

| Column               | Type         | Null | Notes                                    |
| -------------------- | ------------ | ---: | ---------------------------------------- |
| `id`                 | uuid         |   no | PK                                       |
| `code`               | varchar(32)  |   no | Unique, e.g. `KG`, `G`, `L`, `ML`, `PCS` |
| `name_ar`            | varchar(100) |   no |                                          |
| `name_en`            | varchar(100) |  yes |                                          |
| `dimension`          | enum         |   no | See §7                                   |
| **Add** `is_active`  | boolean      |   no | Default `true`                           |
| **Add** `created_at` | timestamptz  |   no |                                          |
| **Add** `updated_at` | timestamptz  |   no |                                          |

Rules:

- Conversion is item-specific and belongs in `item_uoms`, not here.
- A UoM used as a base or alternative UoM cannot be hard-deleted.

### 5.3 `items`

| Column               | Type          | Null | Notes                                 |
| -------------------- | ------------- | ---: | ------------------------------------- |
| `id`                 | uuid          |   no | PK                                    |
| `category_id`        | uuid          |   no | FK `categories.id`; **make NOT NULL** |
| `base_uom_id`        | uuid          |   no | FK `units_of_measure.id`              |
| `sku`                | varchar(64)   |   no | Unique, trimmed                       |
| `name_ar`            | varchar(200)  |   no |                                       |
| `name_en`            | varchar(200)  |  yes |                                       |
| `item_type`          | enum          |   no | See §7                                |
| `min_stock_alert`    | numeric(18,6) |  yes | In base UoM; `>= 0` when present      |
| `is_active`          | boolean       |   no | Default `true`                        |
| **Add** `created_at` | timestamptz   |   no |                                       |
| **Add** `updated_at` | timestamptz   |   no |                                       |

Rules:

- Every item must have a base UoM row in `item_uoms`; create the item and its base row in one transaction.
- `category_id` should point to a real category. Seed an `UNCATEGORIZED` root if business data cannot be classified; do not leave it null.
- `SKU` is immutable after any posted movement references the item.
- Indexes: `category_id`, `base_uom_id`, partial `is_active`.

### 5.4 `item_uoms`

| Column               | Type           | Null | Notes                               |
| -------------------- | -------------- | ---: | ----------------------------------- |
| `id`                 | uuid           |   no | PK                                  |
| `item_id`            | uuid           |   no | FK `items.id`                       |
| `uom_id`             | uuid           |   no | FK `units_of_measure.id`            |
| `conversion_factor`  | numeric(20,10) |   no | `> 0`; base row must be exactly `1` |
| `barcode`            | varchar(128)   |  yes | Unique where not null               |
| `retail_price`       | numeric(18,4)  |  yes | `>= 0`                              |
| `wholesale_price`    | numeric(18,4)  |  yes | `>= 0`                              |
| `is_base`            | boolean        |   no | Default `false`                     |
| **Add** `created_at` | timestamptz    |   no |                                     |
| **Add** `updated_at` | timestamptz    |   no |                                     |

Rules:

- `retail_price` and `wholesale_price` are per this UoM row, not per base UoM.
- `conversion_factor` means **base units per one unit of this row**: `base_qty = entered_qty * conversion_factor`. Example: if base is grams and the row is kilograms, the factor is `1000`.
- Unique `(item_id, uom_id)`.
- Partial unique index: at most one `is_base = true` per item.
- The base row’s `uom_id` must equal `items.base_uom_id`, and its `conversion_factor` must equal `1`.
- Every alternative UoM must have the same `dimension` as the item’s base UoM.
- `base_qty = entered_qty * conversion_factor`; enforce in application and reconciliation checks.
- Barcodes are globally unique when present; an empty string is stored as `NULL`.
- Changing a conversion factor is forbidden after any posted document used the row. Create a new row instead.

### 5.5 `warehouses`

| Column               | Type         | Null | Notes                |
| -------------------- | ------------ | ---: | -------------------- |
| `id`                 | uuid         |   no | PK                   |
| `code`               | varchar(32)  |   no | Unique               |
| `name_ar`            | varchar(200) |   no |                      |
| `is_active`          | boolean      |   no | Default `true`       |
| **Add** `name_en`    | varchar(200) |  yes | Optional display aid |
| **Add** `created_at` | timestamptz  |   no |                      |
| **Add** `updated_at` | timestamptz  |   no |                      |

Rules: a warehouse with stock or posted documents cannot be deleted; deactivate instead.

### 5.6 `inventory_batches`

This is the concrete **stock layer** table. Each row is one receipt-layer. Multiple receipts of the same supplier lot may create multiple rows.

| Column                | Type          | Null | Notes                                                                                |
| --------------------- | ------------- | ---: | ------------------------------------------------------------------------------------ |
| `id`                  | uuid          |   no | PK                                                                                   |
| `warehouse_id`        | uuid          |   no | FK `warehouses.id`                                                                   |
| `item_id`             | uuid          |   no | FK `items.id`                                                                        |
| `batch_number`        | varchar(128)  |   no | Required; **not globally unique**                                                    |
| `unit_cost`           | numeric(18,6) |   no | Effective base-unit cost; `>= 0`; immutable after posting                            |
| `initial_qty`         | numeric(18,6) |   no | `>= 0`; immutable after posting                                                      |
| `remaining_qty`       | numeric(18,6) |   no | `>= 0`; may exceed `initial_qty` after `ADJUSTMENT_IN`; only changed with a movement |
| `production_date`     | date          |  yes |                                                                                      |
| `expiry_date`         | date          |  yes | `>= production_date` when both present                                               |
| `status`              | enum          |   no | See §7                                                                               |
| **Add** `received_at` | timestamptz   |   no | Receipt time; FEFO tiebreaker; default `now()`                                       |
| **Add** `created_at`  | timestamptz   |   no |                                                                                      |
| **Add** `updated_at`  | timestamptz   |   no |                                                                                      |

Rules:

- `batch_number` identifies a supplier/manufacturing lot; it is not a primary key and must not be unique across the schema. Add an index on `(item_id, batch_number)` for lookup.
- A layer is eligible for FEFO only when `status = 'ACTIVE'`, `remaining_qty > 0`, and it is not expired. Expired or quarantined layers require an explicit override.
- `initial_qty` and `unit_cost` are immutable once the receiving document is posted.
- `remaining_qty` is a materialized balance; the append-only `stock_movements` ledger is the audit source of truth. The row is locked with `FOR UPDATE` before any change.
- Purchase/receipt additions create a new layer; do not increase `initial_qty` of an existing posted layer. Controlled `ADJUSTMENT_IN` movements may raise `remaining_qty` above `initial_qty` on the same layer through the ledger. Migration `0007` removes the old `remaining_qty <= initial_qty` table check and trigger guard while retaining `remaining_qty >= 0`.
- When an item is not externally lot-tracked, generate an internal lot code; do not leave `batch_number` null.
- Indexes: FEFO index in §10; `(warehouse_id, item_id, status)`.

### 5.7 `stock_movements`

Append-only inventory ledger. Every quantity change to a layer is represented here.

| Column                         | Type            | Null | Notes                                                                 |
| ------------------------------ | --------------- | ---: | --------------------------------------------------------------------- |
| `id`                           | bigint identity |   no | PK                                                                    |
| `warehouse_id`                 | uuid            |   no | FK `warehouses.id`                                                    |
| `item_id`                      | uuid            |   no | FK `items.id`                                                         |
| `batch_id`                     | uuid            |   no | FK `inventory_batches.id`                                             |
| `movement_type`                | enum            |   no | See §7                                                                |
| `ref_type`                     | enum            |   no | Source document type (`source_document_type` in ARCHITECTURE); see §7 |
| `ref_id`                       | uuid            |  yes | Required except permitted manual/opening types; validated by trigger  |
| `qty_change`                   | numeric(18,6)   |   no | Signed; `<> 0`                                                        |
| `cost_snapshot`                | numeric(18,6)   |   no | Base-unit cost at movement time; `>= 0`                               |
| `balance_after`                | numeric(18,6)   |   no | Layer balance after this movement; `>= 0`                             |
| `created_by`                   | uuid            |   no | FK `users.id`                                                         |
| `created_at`                   | timestamptz     |   no |                                                                       |
| **Add** `source_line_id`       | uuid            |  yes | Document line that caused the movement                                |
| **Add** `reverses_movement_id` | bigint          |  yes | Self-FK for compensating/reversal rows                                |

Rules:

- `balance_after` means the **batch/layer** balance after this row, not the item total. Item/warehouse totals are `SUM` over layers or a separately maintained projection.
- `movement_type` determines the sign convention; `qty_change` must agree with it.
- `INSERT` and `SELECT` only. `UPDATE` and `DELETE` are denied by role permissions and triggers.
- Unique posting guard: `(ref_type, ref_id, source_line_id, movement_type, batch_id)` where `source_line_id IS NOT NULL`. Reversals are linked with `reverses_movement_id` and must not reuse the original key.
- `STOCK_ADJUSTMENT` is restricted to the controlled adjustment flow: `ADJUSTMENT_IN`/`ADJUSTMENT_OUT`, `source_line_id IS NULL`, and a matching `audit_logs` row (`entity_type = 'stock_adjustment'`, `action = 'STOCK_ADJUSTMENT'`, same actor/entity id, and matching batch/item/warehouse/movement/qty plus non-empty reason). See §9.6.
- `REVERSAL_IN`/`REVERSAL_OUT` rows must set `reverses_movement_id`, must use the same batch, must have the exact opposite sign and quantity of the original, and cannot target another reversal; non-reversal types cannot set `reverses_movement_id`. The `balance_after` trigger computes the locked layer balance and rejects negative stock. Direct movement reversal is limited to manual `OPENING_BALANCE`, `ADJUSTMENT_IN`, and `ADJUSTMENT_OUT` rows; document-linked movements must be corrected by reversing the source document.
- `ref_type + ref_id` is polymorphic and is validated by trigger against the allowlist in §9.5.
- Indexes: `(batch_id, created_at DESC)`, `(item_id, warehouse_id, created_at DESC)`, `(ref_type, ref_id)`, `(reverses_movement_id)`.

### 5.8 `stock_transfers`

| Column                         | Type        | Null | Notes                            |
| ------------------------------ | ----------- | ---: | -------------------------------- |
| `id`                           | uuid        |   no | PK                               |
| `doc_no`                       | varchar(32) |   no | Unique; generated by a sequence  |
| `from_warehouse_id`            | uuid        |   no | FK `warehouses.id`               |
| `to_warehouse_id`              | uuid        |   no | FK `warehouses.id`               |
| `status`                       | enum        |   no | `DRAFT` or `POSTED`              |
| `created_by`                   | uuid        |   no | FK `users.id`                    |
| **Add** `posted_at`            | timestamptz |  yes | Required when `POSTED`           |
| **Add** `notes`                | text        |  yes |                                  |
| **Add** `created_at`           | timestamptz |   no |                                  |
| **Add** `updated_at`           | timestamptz |   no |                                  |
| **Add** `reverses_transfer_id` | uuid        |  yes | Self-FK to the reversed transfer |

Rules:

- `from_warehouse_id <> to_warehouse_id`.
- Posted transfers are immutable. A correction is a new reversing transfer, or a documented compensating adjustment.
- A reversing transfer swaps the warehouses, references the original with `reverses_transfer_id`, and must not be reversed again.
- Index `(status, created_at)`, `from_warehouse_id`, `to_warehouse_id`; unique partial index on `reverses_transfer_id` where not null.

### 5.9 `stock_transfer_items`

| Column               | Type          | Null | Notes                                           |
| -------------------- | ------------- | ---: | ----------------------------------------------- |
| `id`                 | uuid          |   no | PK                                              |
| `transfer_id`        | uuid          |   no | FK `stock_transfers.id`                         |
| `item_id`            | uuid          |   no | FK `items.id`                                   |
| `source_batch_id`    | uuid          |   no | FK `inventory_batches.id`                       |
| `dest_batch_id`      | uuid          |  yes | FK `inventory_batches.id`; required when posted |
| `base_qty`           | numeric(18,6) |   no | `> 0`                                           |
| **Add** `line_no`    | integer       |   no | `> 0`; unique per transfer                      |
| **Add** `created_at` | timestamptz   |   no |                                                 |
| **Add** `updated_at` | timestamptz   |   no |                                                 |

Rules:

- `source_batch_id` must belong to `from_warehouse_id` and `item_id`.
- `dest_batch_id` must belong to `to_warehouse_id` and `item_id`.
- On posting, create the destination layer from the source layer’s cost, expiry, and lot data if it does not exist. The destination `unit_cost` equals the source `unit_cost`.
- If a destination layer already exists, it must have the same item, lot, expiry, and `unit_cost`; otherwise create a new layer. Do not merge layers with different costs.
- `base_qty` must not exceed the locked source layer’s `remaining_qty`.
- Indexes: `transfer_id`, `item_id`, `source_batch_id`, `dest_batch_id`.

### 5.10 `repack_orders`

| Column                             | Type        | Null | Notes                          |
| ---------------------------------- | ----------- | ---: | ------------------------------ |
| `id`                               | uuid        |   no | PK                             |
| `doc_no`                           | varchar(32) |   no | Unique                         |
| `warehouse_id`                     | uuid        |   no | FK `warehouses.id`             |
| `order_type`                       | enum        |   no | See §7                         |
| `wastage_treatment`                | enum        |   no | See §7                         |
| `status`                           | enum        |   no | `DRAFT` or `POSTED`            |
| `created_by`                       | uuid        |   no | FK `users.id`                  |
| `posted_at`                        | timestamptz |  yes | Required when `POSTED`         |
| **Add** `notes`                    | text        |  yes |                                |
| **Add** `created_at`               | timestamptz |   no |                                |
| **Add** `updated_at`               | timestamptz |   no |                                |
| **Add** `reverses_repack_order_id` | uuid        |  yes | Self-FK to the reversed repack |

Rules:

- All lines, inputs, and outputs must belong to `warehouse_id`.
- Wastage treatment affects inventory cost allocation only. Phase 1 has no general-ledger/journal table; `EXPENSE` must not create an `expenses` row or a treasury transaction.
- Posted repacks are immutable. A correction is a new reversing repack.
- A reversing repack references the original with `reverses_repack_order_id` and must not be reversed again.
- Index `(status, created_at)`, `warehouse_id`; unique partial index on `reverses_repack_order_id` where not null.

### 5.11 `repack_order_lines`

| Column               | Type          | Null | Notes                                                                                |
| -------------------- | ------------- | ---: | ------------------------------------------------------------------------------------ |
| `id`                 | uuid          |   no | PK                                                                                   |
| `repack_order_id`    | uuid          |   no | FK `repack_orders.id`                                                                |
| `direction`          | enum          |   no | `INPUT` or `OUTPUT`                                                                  |
| `item_id`            | uuid          |   no | FK `items.id`                                                                        |
| `batch_id`           | uuid          |  yes | FK `inventory_batches.id`; required for `INPUT`; optional for `OUTPUT` until posting |
| `uom_id`             | uuid          |   no | FK `units_of_measure.id`                                                             |
| `entered_qty`        | numeric(18,6) |   no | `> 0`                                                                                |
| `base_qty`           | numeric(18,6) |   no | `> 0`; equals `entered_qty * conversion_factor`                                      |
| `allocated_cost`     | numeric(18,4) |  yes | `>= 0`; output cost allocation                                                       |
| **Add** `line_no`    | integer       |   no | `> 0`; unique per order                                                              |
| **Add** `created_at` | timestamptz   |   no |                                                                                      |
| **Add** `updated_at` | timestamptz   |   no |                                                                                      |

Rules:

- `uom_id` must have a matching `item_uoms` row for `item_id`; `base_qty` is derived from that conversion.
- `INPUT`: `batch_id` is required and must belong to the order’s warehouse and `item_id`. The input layer is consumed with `REPACK_OUT`.
- `OUTPUT`: `batch_id` is required at posting; it is the newly created or existing destination layer for the output. The output layer receives `REPACK_IN`. A new output layer is required when the effective output cost differs from an existing layer.
- Wastage is derived, not stored as a line: `sum(INPUT base_qty) - sum(OUTPUT base_qty)`. If positive, post `REPACK_WASTE` on the consumed input layer(s).
- `allocated_cost` is populated by the cost-allocation algorithm at posting. `sum(output allocated_cost) = sum(input cost) - wastage treatment amount`.
- Indexes: `repack_order_id`, `item_id`, `batch_id`.

### 5.12 `parties`

| Column               | Type          | Null | Notes                                             |
| -------------------- | ------------- | ---: | ------------------------------------------------- |
| `id`                 | uuid          |   no | PK                                                |
| `code`               | varchar(32)   |   no | Unique                                            |
| `type`               | enum          |   no | `CUSTOMER`, `SUPPLIER`, `BOTH`                    |
| `name`               | varchar(200)  |   no |                                                   |
| `phone`              | varchar(32)   |  yes |                                                   |
| `credit_limit`       | numeric(18,4) |  yes | `>= 0`                                            |
| `current_balance`    | numeric(18,4) |   no | Materialized; positive = receivable from customer |
| `is_active`          | boolean       |   no | Default `true`                                    |
| **Add** `created_at` | timestamptz   |   no |                                                   |
| **Add** `updated_at` | timestamptz   |   no |                                                   |

Rules:

- `current_balance` is derived from posted invoices, returns, payments, and allocations; it is not user-editable. Sign convention: positive = the party owes Atara (receivable); negative = Atara owes the party (payable/advance).
- Purchases require a `SUPPLIER` or `BOTH` party. Sales require a `CUSTOMER` or `BOTH` party when a customer is present.
- `credit_limit` is advisory; enforce credit policy in the sales service, not by subtracting balance in the database.
- Indexes: `code`, `type`, `phone`, partial `is_active`.

### 5.13 `purchase_invoices`

| Column               | Type          | Null | Notes                                                      |
| -------------------- | ------------- | ---: | ---------------------------------------------------------- |
| `id`                 | uuid          |   no | PK                                                         |
| `doc_no`             | varchar(32)   |   no | Unique                                                     |
| `supplier_id`        | uuid          |   no | FK `parties.id`; supplier/BOTH                             |
| `warehouse_id`       | uuid          |   no | FK `warehouses.id`                                         |
| `invoice_date`       | date          |   no |                                                            |
| `status`             | enum          |   no | `DRAFT` or `POSTED`                                        |
| `total_amount`       | numeric(18,4) |   no | `>= 0`                                                     |
| `paid_amount`        | numeric(18,4) |   no | `>= 0`; `<= total_amount`; derived from posted allocations |
| `landed_cost_extra`  | numeric(18,4) |   no | `>= 0`; capitalized into inventory                         |
| `landed_cost_method` | enum          |   no | See §7; default `NONE`                                     |
| `created_by`         | uuid          |   no | FK `users.id`                                              |
| **Add** `posted_at`  | timestamptz   |  yes |                                                            |
| **Add** `notes`      | text          |  yes |                                                            |
| **Add** `created_at` | timestamptz   |   no |                                                            |
| **Add** `updated_at` | timestamptz   |   no |                                                            |

Rules:

- `paid_amount` is a materialized cache; the authoritative data is `payment_allocations`. Only the payment-posting flow may update it.
- `total_amount = sum(entered_qty * unit_price) + landed_cost_extra`, rounded once at the header.
- `landed_cost_extra` must equal the sum of line `allocated_landed_cost` at posting. When `landed_cost_method = 'NONE'`, `landed_cost_extra` must be `0`.
- Posted purchase invoices are immutable except for `paid_amount`.
- Indexes: `(supplier_id, invoice_date)`, `(warehouse_id, invoice_date)`, `(status, invoice_date)`.

### 5.14 `purchase_invoice_items`

| Column                  | Type          | Null | Notes                                                            |
| ----------------------- | ------------- | ---: | ---------------------------------------------------------------- |
| `id`                    | uuid          |   no | PK                                                               |
| `purchase_invoice_id`   | uuid          |   no | FK `purchase_invoices.id`                                        |
| `item_id`               | uuid          |   no | FK `items.id`                                                    |
| `item_uom_id`           | uuid          |   no | FK `item_uoms.id`; must belong to `item_id`                      |
| `batch_id`              | uuid          |  yes | FK `inventory_batches.id`; required for stocked items at posting |
| `entered_qty`           | numeric(18,6) |   no | `> 0`                                                            |
| `base_qty`              | numeric(18,6) |   no | `> 0`; equals `entered_qty * conversion_factor`                  |
| `unit_price`            | numeric(18,4) |   no | Per entered UoM; `>= 0`                                          |
| `allocated_landed_cost` | numeric(18,4) |   no | `>= 0`                                                           |
| `effective_base_cost`   | numeric(18,6) |   no | `>= 0`; computed and stored when the draft line is created      |
| **Add** `line_no`       | integer       |   no | `> 0`; unique per invoice                                        |
| **Add** `created_at`    | timestamptz   |   no |                                                                  |
| **Add** `updated_at`    | timestamptz   |   no |                                                                  |

Rules:

- `batch_id` is created/selected during posting for stocked items. It is null for service/non-stocked lines.
- `effective_base_cost = (unit_price / conversion_factor) + (allocated_landed_cost / base_qty)`, rounded once with `DecimalMath`; `unit_price` is per entered UoM and `conversion_factor` is base units per entered UoM.
- The line’s batch must belong to the invoice warehouse and item.
- Indexes: `purchase_invoice_id`, `item_id`, `batch_id`.

### 5.15 `purchase_returns`

| Column                | Type          | Null | Notes                     |
| --------------------- | ------------- | ---: | ------------------------- |
| `id`                  | uuid          |   no | PK                        |
| `doc_no`              | varchar(32)   |   no | Unique                    |
| `purchase_invoice_id` | uuid          |   no | FK `purchase_invoices.id` |
| `return_date`         | date          |   no |                           |
| `status`              | enum          |   no | `DRAFT` or `POSTED`       |
| `total_amount`        | numeric(18,4) |   no | `>= 0`                    |
| `created_by`          | uuid          |   no | FK `users.id`             |
| **Add** `posted_at`   | timestamptz   |  yes |                           |
| **Add** `notes`       | text          |  yes |                           |
| **Add** `created_at`  | timestamptz   |   no |                           |
| **Add** `updated_at`  | timestamptz   |   no |                           |

Rules:

- The referenced purchase invoice must be `POSTED`.
- Cumulative returned quantity may not exceed purchased quantity minus prior posted returns, at the original-line level.
- Posted returns are immutable.
- Indexes: `purchase_invoice_id`, `(status, return_date)`.

### 5.16 `purchase_return_items`

| Column                     | Type          | Null | Notes                          |
| -------------------------- | ------------- | ---: | ------------------------------ |
| `id`                       | uuid          |   no | PK                             |
| `purchase_return_id`       | uuid          |   no | FK `purchase_returns.id`       |
| `purchase_invoice_item_id` | uuid          |   no | FK `purchase_invoice_items.id` |
| `batch_id`                 | uuid          |   no | FK `inventory_batches.id`      |
| `base_qty`                 | numeric(18,6) |   no | `> 0`                          |
| `line_total`               | numeric(18,4) |   no | `>= 0`                         |
| **Add** `line_no`          | integer       |   no | `> 0`; unique per return       |
| **Add** `created_at`       | timestamptz   |   no |                                |
| **Add** `updated_at`       | timestamptz   |   no |                                |

Rules:

- The original line must belong to the return’s purchase invoice.
- The batch must match the original line’s item/warehouse and must have enough remaining quantity.
- Posting reduces the batch with `PURCHASE_RETURN_OUT` and adjusts payables/party balance.

### 5.17 `sales_invoices`

| Column               | Type          | Null | Notes                                               |
| -------------------- | ------------- | ---: | --------------------------------------------------- |
| `id`                 | uuid          |   no | PK                                                  |
| `doc_no`             | varchar(32)   |   no | Unique                                              |
| `customer_id`        | uuid          |  yes | FK `parties.id`; null for walk-in                   |
| `warehouse_id`       | uuid          |   no | FK `warehouses.id`                                  |
| `sale_channel`       | enum          |   no | See §7                                              |
| `invoice_date`       | date          |   no |                                                     |
| `status`             | enum          |   no | `DRAFT` or `POSTED`                                 |
| `total_amount`       | numeric(18,4) |   no | `>= 0`                                              |
| `paid_amount`        | numeric(18,4) |   no | `>= 0`; `<= total_amount`; derived from allocations |
| `total_cogs`         | numeric(18,4) |   no | `>= 0`; sum of item-batch `line_cogs`               |
| `created_by`         | uuid          |   no | FK `users.id`                                       |
| **Add** `posted_at`  | timestamptz   |  yes |                                                     |
| **Add** `notes`      | text          |  yes |                                                     |
| **Add** `created_at` | timestamptz   |   no |                                                     |
| **Add** `updated_at` | timestamptz   |   no |                                                     |

Rules:

- A non-null customer must be `CUSTOMER` or `BOTH`.
- `total_amount = sum(line_total)`, rounded once at the header; no discounts or taxes in Phase 1.
- `paid_amount` is updated only through payment allocation.
- `total_cogs` is stored at posting from `sales_invoice_item_batches`.
- Posted sales invoices are immutable except for `paid_amount`.
- Indexes: `(customer_id, invoice_date)`, `(warehouse_id, invoice_date)`, `(status, invoice_date)`.

### 5.18 `sales_invoice_items`

| Column               | Type          | Null | Notes                                           |
| -------------------- | ------------- | ---: | ----------------------------------------------- |
| `id`                 | uuid          |   no | PK                                              |
| `sales_invoice_id`   | uuid          |   no | FK `sales_invoices.id`                          |
| `item_id`            | uuid          |   no | FK `items.id`                                   |
| `item_uom_id`        | uuid          |   no | FK `item_uoms.id`; must belong to `item_id`     |
| `entered_qty`        | numeric(18,6) |   no | `> 0`                                           |
| `base_qty`           | numeric(18,6) |   no | `> 0`; equals `entered_qty * conversion_factor` |
| `unit_sell_price`    | numeric(18,4) |   no | Per entered UoM; `>= 0`                         |
| `line_total`         | numeric(18,4) |   no | `>= 0`                                          |
| **Add** `line_no`    | integer       |   no | `> 0`; unique per invoice                       |
| **Add** `created_at` | timestamptz   |   no |                                                 |
| **Add** `updated_at` | timestamptz   |   no |                                                 |

Rule: for `STOCKED` lines, `sum(sales_invoice_item_batches.deducted_base_qty)` must equal `base_qty` at posting; `NON_STOCKED` and `SERVICE` lines require no allocation rows.

### 5.19 `sales_invoice_item_batches`

| Column                  | Type          | Null | Notes                                                       |
| ----------------------- | ------------- | ---: | ----------------------------------------------------------- |
| `id`                    | uuid          |   no | PK                                                          |
| `sales_invoice_item_id` | uuid          |   no | FK `sales_invoice_items.id`                                 |
| `batch_id`              | uuid          |   no | FK `inventory_batches.id`                                   |
| `deducted_base_qty`     | numeric(18,6) |   no | `> 0`                                                       |
| `unit_cost_price`       | numeric(18,6) |   no | `>= 0`; batch cost at sale                                  |
| `line_cogs`             | numeric(18,4) |   no | `>= 0`; `deducted_base_qty * unit_cost_price`, rounded once |
| **Add** `created_at`    | timestamptz   |   no |                                                             |

Rules:

- One row per invoice line and batch: unique `(sales_invoice_item_id, batch_id)`.
- The batch must belong to the invoice warehouse and item and must be eligible for FEFO.
- Sum of `line_cogs` equals the sales invoice `total_cogs`.
- This table is the allocation record; the actual deducted quantity is mirrored by `stock_movements` with `SALE_OUT`.

### 5.20 `sales_returns`

| Column               | Type          | Null | Notes                  |
| -------------------- | ------------- | ---: | ---------------------- |
| `id`                 | uuid          |   no | PK                     |
| `doc_no`             | varchar(32)   |   no | Unique                 |
| `sales_invoice_id`   | uuid          |   no | FK `sales_invoices.id` |
| `return_date`        | date          |   no |                        |
| `status`             | enum          |   no | `DRAFT` or `POSTED`    |
| `total_amount`       | numeric(18,4) |   no | `>= 0`; original sale value of returned quantities |
| `created_by`         | uuid          |   no | FK `users.id`          |
| **Add** `posted_at`  | timestamptz   |  yes |                        |
| **Add** `notes`      | text          |  yes |                        |
| **Add** `created_at` | timestamptz   |   no |                        |
| **Add** `updated_at` | timestamptz   |   no |                        |

Rule: the referenced sales invoice must be `POSTED`; posted returns are immutable.

### 5.21 `sales_return_items`

| Column                        | Type          | Null | Notes                              |
| ----------------------------- | ------------- | ---: | ---------------------------------- |
| `id`                          | uuid          |   no | PK                                 |
| `sales_return_id`             | uuid          |   no | FK `sales_returns.id`              |
| `sales_invoice_item_batch_id` | uuid          |   no | FK `sales_invoice_item_batches.id` |
| `base_qty`                    | numeric(18,6) |   no | `> 0`                              |
| `line_total`                  | numeric(18,4) |   no | `>= 0`                             |
| **Add** `line_no`             | integer       |   no | `> 0`; unique per return           |
| **Add** `created_at`          | timestamptz   |   no |                                    |
| **Add** `updated_at`          | timestamptz   |   no |                                    |

Rules:

- The original item-batch row must belong to the return’s sales invoice.
- `line_total = base_qty * (sales_invoice_items.line_total / sales_invoice_items.base_qty)`, rounded once, so returns are valued at the original sale value rather than COGS.
- Cumulative returned quantity across all lines of the return, including prior posted returns, may not exceed the sold allocation quantity for that item-batch row.
- Posting creates `SALES_RETURN_IN`. Restock to the original batch when it still exists, is `ACTIVE`, and is not expired; otherwise create a new active layer at the returned unit cost. The return service must record the chosen destination layer; a dedicated disposition column is not present in Phase 1.

### 5.22 `financial_accounts`

| Column               | Type          | Null | Notes                        |
| -------------------- | ------------- | ---: | ---------------------------- |
| `id`                 | uuid          |   no | PK                           |
| `code`               | varchar(32)   |   no | Unique                       |
| `name_ar`            | varchar(200)  |   no |                              |
| `type`               | enum          |   no | See §7                       |
| `currency`           | char(3)       |   no | `EGP` in Phase 1             |
| `current_balance`    | numeric(18,4) |   no | Materialized; ledger-derived |
| `is_active`          | boolean       |   no | Default `true`               |
| **Add** `created_at` | timestamptz   |   no |                              |
| **Add** `updated_at` | timestamptz   |   no |                              |

Rules:

- `current_balance` may be positive or negative depending on account type/business policy; do not add a blanket non-negative check. The treasury service enforces any overdraft policy.
- The append-only `treasury_transactions` ledger is authoritative; `current_balance` is a locked, transactionally updated cache.
- Index `(type, is_active)`.

### 5.23 `payments`

| Column                        | Type          | Null | Notes                                                                  |
| ----------------------------- | ------------- | ---: | ---------------------------------------------------------------------- |
| `id`                          | uuid          |   no | PK                                                                     |
| `doc_no`                      | varchar(32)   |   no | Unique                                                                 |
| `direction`                   | enum          |   no | `IN` (receipt) or `OUT` (payment)                                      |
| `party_id`                    | uuid          |  yes | FK `parties.id`; required for invoice allocations except walk-in sales |
| `account_id`                  | uuid          |   no | FK `financial_accounts.id`                                             |
| `amount`                      | numeric(18,4) |   no | `> 0`                                                                  |
| `payment_date`                | date          |   no |                                                                        |
| `status`                      | enum          |   no | `DRAFT` or `POSTED`                                                    |
| `created_by`                  | uuid          |   no | FK `users.id`                                                          |
| **Add** `posted_at`           | timestamptz   |  yes |                                                                        |
| **Add** `notes`               | text          |  yes |                                                                        |
| **Add** `created_at`          | timestamptz   |   no |                                                                        |
| **Add** `updated_at`          | timestamptz   |   no |                                                                        |
| **Add** `reverses_payment_id` | uuid          |  yes | Self-FK `payments.id`; one reversal per payment (partial unique index) |

Rules:

- `IN` increases the account; `OUT` decreases it.
- A posted payment is immutable.
- The sum of allocations must be `<= amount`; unallocated amounts are advances.
- Migration `0007` models payment reversal as a new opposite-direction payment linked by `reverses_payment_id`. It must match the original account, party (including null walk-in party), and amount, must not reverse a reversal, and can occur at most once. Posting the reversal appends an opposite linked treasury transaction, replenishes/refunds the account (an outbound reversal payment still requires sufficient account balance), reverses allocations, restores invoice `paid_amount`, and adjusts party balance in one transaction. Exposed as `POST /treasury/payments/:paymentId/reverse`.
- Indexes: `(party_id, payment_date)`, `(account_id, payment_date)`, `(status, payment_date)`, `(reverses_payment_id)` partial unique.

### 5.24 `payment_allocations`

| Column                           | Type          | Null | Notes                                                                             |
| -------------------------------- | ------------- | ---: | --------------------------------------------------------------------------------- |
| `id`                             | uuid          |   no | PK                                                                                |
| `payment_id`                     | uuid          |   no | FK `payments.id`                                                                  |
| `invoice_type`                   | enum          |   no | `SALES` or `PURCHASE`                                                             |
| `invoice_id`                     | uuid          |   no | Polymorphic; **no FK**; validated by trigger                                      |
| `allocated_amount`               | numeric(18,4) |   no | `> 0`                                                                             |
| `created_at`                     | timestamptz   |   no |                                                                                   |
| **Add** `reverses_allocation_id` | uuid          |  yes | Self-FK `payment_allocations.id`; partial unique, set only on reversal allocation |

Rules:

- Unique `(payment_id, invoice_type, invoice_id)`.
- `payment_allocations` is append-only: `UPDATE` and `DELETE` are rejected by trigger, and new allocations cannot be added to a `POSTED` payment. Reversal allocations mirror the original allocation exactly (same invoice type/id and amount) and are paid by the payment that reverses the original payment.
- `invoice_type = 'SALES'` requires the payment direction `IN`; `PURCHASE` requires `OUT`. For reversal allocations the effective direction is the reversal payment’s opposite direction.
- The invoice must exist in the corresponding table and be `POSTED`.
- When both payment and invoice have a party, they must match. A walk-in sales invoice and a null-party payment may match only when the invoice’s customer is null.
- `sum(allocated_amount)` for one payment must not exceed `payments.amount`.
- The invoice’s `paid_amount` is updated atomically by the payment-posting/allocation service; reversal restores it via procurement/sales services and enforces it does not go below zero. The allocation rows are the source of truth.
- Indexes: `(invoice_type, invoice_id)`, `payment_id`, `(reverses_allocation_id)` partial unique.

### 5.25 `expenses`

| Column                        | Type          | Null | Notes                                                                  |
| ----------------------------- | ------------- | ---: | ---------------------------------------------------------------------- |
| `id`                          | uuid          |   no | PK                                                                     |
| `doc_no`                      | varchar(32)   |   no | Unique                                                                 |
| `account_id`                  | uuid          |   no | FK `financial_accounts.id`                                             |
| `category`                    | varchar(100)  |   no | Operational category only; non-empty                                   |
| `amount`                      | numeric(18,4) |   no | `> 0`                                                                  |
| `expense_date`                | date          |   no |                                                                        |
| `status`                      | enum          |   no | `DRAFT` or `POSTED`                                                    |
| `created_by`                  | uuid          |   no | FK `users.id`                                                          |
| **Add** `posted_at`           | timestamptz   |  yes |                                                                        |
| **Add** `notes`               | text          |  yes |                                                                        |
| **Add** `created_at`          | timestamptz   |   no |                                                                        |
| **Add** `updated_at`          | timestamptz   |   no |                                                                        |
| **Add** `reverses_expense_id` | uuid          |  yes | Self-FK `expenses.id`; one reversal per expense (partial unique index) |

Rules:

- Expenses are operational and must never be capitalized into inventory.
- Posting decreases the account and inserts a treasury transaction.
- Posted expenses are immutable. Migration `0007` models expense reversal as a new posted expense linked by `reverses_expense_id`, matching the original account and amount, not reversing a reversal, and at most once. Reversal posts an opposite linked treasury transaction (`CASH_IN`) and records an audit row. Exposed as `POST /treasury/expenses/:expenseId/reverse`.
- Index `(account_id, expense_date)`, `(status, expense_date)`, `(reverses_expense_id)` partial unique.

### 5.26 `treasury_transactions`

Append-only treasury ledger.

| Column                            | Type            | Null | Notes                                                             |
| --------------------------------- | --------------- | ---: | ----------------------------------------------------------------- |
| `id`                              | bigint identity |   no | PK                                                                |
| `account_id`                      | uuid            |   no | FK `financial_accounts.id`                                        |
| `txn_type`                        | enum            |   no | See §7                                                            |
| `amount_signed`                   | numeric(18,4)   |   no | Signed; `<> 0`                                                    |
| `balance_after`                   | numeric(18,4)   |   no | Account balance after this row                                    |
| `ref_type`                        | enum            |   no | Source type (`source_document_type` in ARCHITECTURE)              |
| `ref_id`                          | uuid            |  yes | Required except permitted manual/opening types; trigger-validated |
| `created_by`                      | uuid            |   no | FK `users.id`                                                     |
| `created_at`                      | timestamptz     |   no |                                                                   |
| **Add** `source_line_id`          | uuid            |  yes | Payment/expense line where applicable                             |
| **Add** `reverses_transaction_id` | bigint          |  yes | Self-FK for compensating rows                                     |

Rules:

- `INSERT` and `SELECT` only; no `UPDATE`/`DELETE`.
- `balance_after` is the account balance after this transaction. The service locks the account row before computing it.
- Unique `(ref_type, ref_id, source_line_id, txn_type)` where applicable; reversal rows use `reverses_transaction_id`. A payment/expense reversal transaction must reverse the original row exactly on the same account, and reversal transactions cannot themselves be reversed.
- `ACCOUNT_TRANSFER` and `MANUAL_ADJUSTMENT` are reserved until a dedicated transfer/adjustment record exists; do not expose them as free-form transaction types.
- Polymorphic `ref_type/ref_id` is validated by trigger (§9.5).
- Indexes: `(account_id, created_at DESC)`, `(ref_type, ref_id)`, `(reverses_transaction_id)`.

### 5.27 `roles`

| Column               | Type         | Null | Notes                                        |
| -------------------- | ------------ | ---: | -------------------------------------------- |
| `id`                 | uuid         |   no | PK                                           |
| `code`               | varchar(32)  |   no | Unique                                       |
| `name_ar`            | varchar(100) |   no |                                              |
| `permissions`        | text[]       |   no | Default `'{}'`; allowlisted permission codes |
| **Add** `name_en`    | varchar(100) |  yes |                                              |
| **Add** `created_at` | timestamptz  |   no |                                              |
| **Add** `updated_at` | timestamptz  |   no |                                              |

Rules:

- Permission strings are validated by the auth service against a code allowlist; the database rejects null and duplicate array elements.
- Roles referenced by users cannot be hard-deleted; deactivate or reassign.

### 5.28 `users`

| Column                  | Type         | Null | Notes                               |
| ----------------------- | ------------ | ---: | ----------------------------------- |
| `id`                    | uuid         |   no | PK                                  |
| `role_id`               | uuid         |   no | FK `roles.id`                       |
| `username`              | varchar(64)  |   no | Unique, case-insensitive            |
| `password_hash`         | text         |   no | Never plaintext; Argon2/bcrypt hash |
| `full_name`             | varchar(200) |   no |                                     |
| `is_active`             | boolean      |   no | Default `true`                      |
| **Add** `created_at`    | timestamptz  |   no |                                     |
| **Add** `updated_at`    | timestamptz  |   no |                                     |
| **Add** `last_login_at` | timestamptz  |  yes | Operational, not audit authority    |

Rules: users are never hard-deleted while referenced by documents or ledgers; deactivate instead. Password hashes are never logged.

### 5.29 `audit_logs`

| Column        | Type            | Null | Notes                                                                                                           |
| ------------- | --------------- | ---: | --------------------------------------------------------------------------------------------------------------- |
| `id`          | bigint identity |   no | PK                                                                                                              |
| `user_id`     | uuid            |  yes | Actor; **no FK** to preserve history                                                                            |
| `action`      | varchar(64)     |   no | e.g. `CREATE`, `UPDATE`, `POST`, `REVERSE`, `LOGIN`, `PAYMENT_REVERSAL`, `EXPENSE_REVERSAL`, `STOCK_ADJUSTMENT` |
| `entity_type` | varchar(64)     |   no | Logical table/domain name                                                                                       |
| `entity_id`   | text            |   no | String form of the entity key                                                                                   |
| `old_values`  | jsonb           |  yes | Redacted                                                                                                        |
| `new_values`  | jsonb           |  yes | Redacted                                                                                                        |
| `ip_address`  | inet            |  yes |                                                                                                                 |
| `created_at`  | timestamptz     |   no |                                                                                                                 |

Rules:

- Append-only; `INSERT` and `SELECT` only.
- No FK on `user_id`: a user deletion/anonymization must not rewrite history.
- Audited business mutations insert their audit row through the caller’s transaction client so the audit and business changes commit or roll back together. Coverage includes procurement/sales document creation and posting, payments/allocations/expenses, and stock movements; stock-adjustment audit rows remain the authoritative reference checked by the stock-movement trigger. Actor resolution prefers the authenticated actor context, using optional `createdBy` only as a fallback.
- Never store passwords, hashes, tokens, or full payment account secrets in `old_values`/`new_values`; use redaction.
- Indexes: `(entity_type, entity_id, created_at DESC)`, `(user_id, created_at DESC)`, `(action, created_at DESC)`.
- Optional monthly partitioning is allowed when volume requires it; partitioning must not change the logical contract.

### 5.30 Required Auxiliary Table (not in ERD): `idempotency_keys`

The architecture requires idempotency for every critical mutation, but the ERD has no storage for it. Add:

| Column          | Type         | Null | Notes                                |
| --------------- | ------------ | ---: | ------------------------------------ |
| `id`            | uuid         |   no | PK                                   |
| `scope`         | varchar(64)  |   no | Operation/route scope                |
| `key`           | varchar(200) |   no | Client idempotency key               |
| `request_hash`  | varchar(64)  |   no | Hash of canonical request            |
| `status`        | enum         |   no | `IN_PROGRESS`, `COMPLETED`, `FAILED` |
| `resource_type` | varchar(64)  |  yes | Result document type                 |
| `resource_id`   | text         |  yes | Result identifier                    |
| `response_body` | jsonb        |  yes | Replay payload                       |
| `created_at`    | timestamptz  |   no |                                      |
| `completed_at`  | timestamptz  |  yes |                                      |

Constraints: unique `(scope, key)`. Insert the claim in the same transaction as the mutation; a handler failure rolls back the claim and mutation together so the same key can be retried. A duplicate completed key with a different `request_hash` is rejected. Fresh `IN_PROGRESS` rows conflict; legacy `FAILED` rows and stale `IN_PROGRESS` leases older than 5 minutes (measured from `created_at`) are atomically reclaimed.

---

## 6. Relationship Matrix

| Parent                       | Child                        | FK                            | Cardinality | Required                  |
| ---------------------------- | ---------------------------- | ----------------------------- | ----------- | ------------------------- |
| `categories`                 | `categories`                 | `parent_id`                   | 0..1 → 0..N | no                        |
| `categories`                 | `items`                      | `category_id`                 | 1 → 0..N    | yes                       |
| `units_of_measure`           | `items`                      | `base_uom_id`                 | 1 → 0..N    | yes                       |
| `items`                      | `item_uoms`                  | `item_id`                     | 1 → 1..N    | yes                       |
| `units_of_measure`           | `item_uoms`                  | `uom_id`                      | 1 → 0..N    | yes                       |
| `warehouses`                 | `inventory_batches`          | `warehouse_id`                | 1 → 0..N    | yes                       |
| `items`                      | `inventory_batches`          | `item_id`                     | 1 → 0..N    | yes                       |
| `warehouses`                 | `stock_movements`            | `warehouse_id`                | 1 → 0..N    | yes                       |
| `items`                      | `stock_movements`            | `item_id`                     | 1 → 0..N    | yes                       |
| `inventory_batches`          | `stock_movements`            | `batch_id`                    | 1 → 0..N    | yes                       |
| `stock_movements`            | `stock_movements`            | `reverses_movement_id`        | 0..1 → 0..N | no                        |
| `warehouses`                 | `stock_transfers`            | `from_warehouse_id`           | 1 → 0..N    | yes                       |
| `warehouses`                 | `stock_transfers`            | `to_warehouse_id`             | 1 → 0..N    | yes                       |
| `stock_transfers`            | `stock_transfers`            | `reverses_transfer_id`        | 0..1 → 0..N | no                        |
| `stock_transfers`            | `stock_transfer_items`       | `transfer_id`                 | 1 → 1..N    | yes                       |
| `items`                      | `stock_transfer_items`       | `item_id`                     | 1 → 0..N    | yes                       |
| `inventory_batches`          | `stock_transfer_items`       | `source_batch_id`             | 1 → 0..N    | yes                       |
| `inventory_batches`          | `stock_transfer_items`       | `dest_batch_id`               | 0..1 → 0..N | no                        |
| `warehouses`                 | `repack_orders`              | `warehouse_id`                | 1 → 0..N    | yes                       |
| `repack_orders`              | `repack_orders`              | `reverses_repack_order_id`    | 0..1 → 0..N | no                        |
| `repack_orders`              | `repack_order_lines`         | `repack_order_id`             | 1 → 1..N    | yes                       |
| `items`                      | `repack_order_lines`         | `item_id`                     | 1 → 0..N    | yes                       |
| `inventory_batches`          | `repack_order_lines`         | `batch_id`                    | 0..1 → 0..N | input yes; output at post |
| `units_of_measure`           | `repack_order_lines`         | `uom_id`                      | 1 → 0..N    | yes                       |
| `parties`                    | `purchase_invoices`          | `supplier_id`                 | 1 → 0..N    | yes                       |
| `warehouses`                 | `purchase_invoices`          | `warehouse_id`                | 1 → 0..N    | yes                       |
| `purchase_invoices`          | `purchase_invoice_items`     | `purchase_invoice_id`         | 1 → 1..N    | yes                       |
| `items`                      | `purchase_invoice_items`     | `item_id`                     | 1 → 0..N    | yes                       |
| `item_uoms`                  | `purchase_invoice_items`     | `item_uom_id`                 | 1 → 0..N    | yes                       |
| `inventory_batches`          | `purchase_invoice_items`     | `batch_id`                    | 0..1 → 0..N | stocked at post           |
| `purchase_invoices`          | `purchase_returns`           | `purchase_invoice_id`         | 1 → 0..N    | yes                       |
| `purchase_returns`           | `purchase_return_items`      | `purchase_return_id`          | 1 → 1..N    | yes                       |
| `purchase_invoice_items`     | `purchase_return_items`      | `purchase_invoice_item_id`    | 1 → 0..N    | yes                       |
| `inventory_batches`          | `purchase_return_items`      | `batch_id`                    | 1 → 0..N    | yes                       |
| `parties`                    | `sales_invoices`             | `customer_id`                 | 0..1 → 0..N | no                        |
| `warehouses`                 | `sales_invoices`             | `warehouse_id`                | 1 → 0..N    | yes                       |
| `sales_invoices`             | `sales_invoice_items`        | `sales_invoice_id`            | 1 → 1..N    | yes                       |
| `items`                      | `sales_invoice_items`        | `item_id`                     | 1 → 0..N    | yes                       |
| `item_uoms`                  | `sales_invoice_items`        | `item_uom_id`                 | 1 → 0..N    | yes                       |
| `sales_invoice_items`        | `sales_invoice_item_batches` | `sales_invoice_item_id`       | 1 → 1..N    | yes                       |
| `inventory_batches`          | `sales_invoice_item_batches` | `batch_id`                    | 1 → 0..N    | yes                       |
| `sales_invoices`             | `sales_returns`              | `sales_invoice_id`            | 1 → 0..N    | yes                       |
| `sales_returns`              | `sales_return_items`         | `sales_return_id`             | 1 → 1..N    | yes                       |
| `sales_invoice_item_batches` | `sales_return_items`         | `sales_invoice_item_batch_id` | 1 → 0..N    | yes                       |
| `parties`                    | `payments`                   | `party_id`                    | 0..1 → 0..N | no                        |
| `financial_accounts`         | `payments`                   | `account_id`                  | 1 → 0..N    | yes                       |
| `payments`                   | `payment_allocations`        | `payment_id`                  | 1 → 0..N    | yes                       |
| `financial_accounts`         | `expenses`                   | `account_id`                  | 1 → 0..N    | yes                       |
| `financial_accounts`         | `treasury_transactions`      | `account_id`                  | 1 → 0..N    | yes                       |
| `treasury_transactions`      | `treasury_transactions`      | `reverses_transaction_id`     | 0..1 → 0..N | no                        |
| `roles`                      | `users`                      | `role_id`                     | 1 → 0..N    | yes                       |
| `users`                      | `audit_logs`                 | logical `user_id`             | 0..1 → 0..N | no                        |
| `sales_invoices`             | `payment_allocations`        | polymorphic `invoice_id`      | 0..N → 0..N | trigger only              |
| `purchase_invoices`          | `payment_allocations`        | polymorphic `invoice_id`      | 0..N → 0..N | trigger only              |

---

## 7. Enum Domains

The ERD names enum columns but does not define their values. Freeze these domains for Phase 1.

| Enum column                            | Values                                                                                                                                                                                                                              | Notes                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `units_of_measure.dimension`           | `MASS`, `VOLUME`, `COUNT`, `LENGTH`                                                                                                                                                                                                 | Alternative UoM dimension must match base.                                            |
| `items.item_type`                      | `STOCKED`, `NON_STOCKED`, `SERVICE`                                                                                                                                                                                                 | Only `STOCKED` creates inventory layers.                                              |
| `inventory_batches.status`             | `ACTIVE`, `QUARANTINED`, `DEPLETED`, `DISPOSED`                                                                                                                                                                                     | FEFO only `ACTIVE`. `EXPIRED` is derived from date, not a status.                     |
| `stock_movements.movement_type`        | `OPENING_BALANCE`, `PURCHASE_IN`, `PURCHASE_RETURN_OUT`, `SALES_OUT`, `SALES_RETURN_IN`, `TRANSFER_OUT`, `TRANSFER_IN`, `REPACK_IN`, `REPACK_OUT`, `REPACK_WASTE`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, `REVERSAL_IN`, `REVERSAL_OUT` | Sign is determined by type; `REVERSAL_*` must link the original.                      |
| `stock_movements.ref_type`             | `PURCHASE_INVOICE`, `PURCHASE_RETURN`, `SALES_INVOICE`, `SALES_RETURN`, `STOCK_TRANSFER`, `REPACK_ORDER`, `STOCK_ADJUSTMENT`, `OPENING_BALANCE`                                                                                     | Allowlist checked by trigger.                                                         |
| document `status`                      | `DRAFT`, `POSTED`                                                                                                                                                                                                                   | No `CANCELLED`/`REVERSED`; post is one-way, reversal is a new document.               |
| `repack_orders.order_type`             | `REPACK`, `BULK_SPLIT`, `KIT_ASSEMBLY`                                                                                                                                                                                              | Phase 1 may use `REPACK` initially; keep values reserved only if implemented.         |
| `repack_orders.wastage_treatment`      | `EXPENSE`, `CAPITALIZE_TO_OUTPUT`                                                                                                                                                                                                   | `EXPENSE` moves loss out of inventory; `CAPITALIZE_TO_OUTPUT` adds it to output cost. |
| `repack_order_lines.direction`         | `INPUT`, `OUTPUT`                                                                                                                                                                                                                   | Wastage is derived, not a line.                                                       |
| `parties.type`                         | `CUSTOMER`, `SUPPLIER`, `BOTH`                                                                                                                                                                                                      | A `BOTH` party can appear on either side.                                             |
| `purchase_invoices.landed_cost_method` | `NONE`, `BY_VALUE`, `BY_QUANTITY`, `BY_WEIGHT`                                                                                                                                                                                      | `BY_WEIGHT` requires future weight metadata; do not enable until present.             |
| `sales_invoices.sale_channel`          | `RETAIL`, `WHOLESALE`, `ONLINE`                                                                                                                                                                                                     | Reporting only; no tax/discount semantics.                                            |
| `financial_accounts.type`              | `CASH`, `BANK`, `WALLET`, `SAFE`, `OTHER`                                                                                                                                                                                           | Business policy determines negativity/overdraft.                                      |
| `payments.direction`                   | `IN`, `OUT`                                                                                                                                                                                                                         | `IN` = receipt; `OUT` = payment.                                                      |
| `payment_allocations.invoice_type`     | `SALES`, `PURCHASE`                                                                                                                                                                                                                 | Must agree with payment direction.                                                    |
| `expenses`                             | no enum for category                                                                                                                                                                                                                | `category` is operational text, validated by service.                                 |
| `treasury_transactions.txn_type`       | `CASH_IN`, `CASH_OUT`, `TRANSFER_IN`, `TRANSFER_OUT`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`                                                                                                                                             | `amount_signed` must match direction.                                                 |
| `treasury_transactions.ref_type`       | `PAYMENT`, `EXPENSE`, `ACCOUNT_TRANSFER`, `MANUAL_ADJUSTMENT`, `OPENING_BALANCE`                                                                                                                                                    | Allowlist checked by trigger.                                                         |
| `idempotency_keys.status`              | `IN_PROGRESS`, `COMPLETED`, `FAILED`                                                                                                                                                                                                | Auxiliary table; not part of the 29 ERD entities.                                     |

If native PostgreSQL enums are used, add a migration step for each future value. If `varchar + CHECK` is used, keep the same values and centralize the list in the application. Do not accept arbitrary values.

---

## 8. Precision, Rounding, and Base UoM

### 8.1 Column precision

| Value class                        | Type                               | Examples                                                                                        |
| ---------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| Money / balances / prices / totals | `numeric(18,4)`                    | `total_amount`, `paid_amount`, `unit_price`, `retail_price`, `current_balance`, `amount_signed` |
| Quantities                         | `numeric(18,6)`                    | `initial_qty`, `remaining_qty`, `base_qty`, `qty_change`, `min_stock_alert`                     |
| Unit costs / cost snapshots        | `numeric(18,6)`                    | `unit_cost`, `effective_base_cost`, `unit_cost_price`, `cost_snapshot`                          |
| Conversion factors                 | `numeric(20,10)`                   | `conversion_factor`                                                                             |
| Future weights                     | `numeric(18,6)` in base weight UoM | only when a weight dimension/column is introduced                                               |

No floating-point database types. In application code, all domain arithmetic uses `decimal.js` through `src/common/decimal.math.ts`; native JavaScript arithmetic on money/quantities is forbidden. Serialize `numeric` values as fixed-scale strings at API boundaries.

### 8.2 Rounding

- Round only at defined boundaries: line total, allocation, COGS, effective cost.
- Use `ROUND_HALF_UP` via `DecimalMath`.
- Do not round intermediate conversion results before multiplying; keep full precision until the final stored value.
- A line’s `base_qty` is derived from `entered_qty * conversion_factor` and stored at `numeric(18,6)`.
- `effective_base_cost` is rounded once per line.
- `line_cogs` is rounded once per item-batch allocation.

### 8.3 Base UoM invariants

1. `items.base_uom_id` is required.
2. Exactly one `item_uoms` row per item has `is_base = true`.
3. That row has `uom_id = items.base_uom_id` and `conversion_factor = 1`.
4. Every persisted stock quantity is in the item’s base UoM.
5. Alternative UoMs are presentation/purchasing units only.
6. The `dimension` of an alternative UoM equals the base UoM’s dimension.
7. Missing conversion or a wrong dimension throws a domain exception; no implicit conversion from names or free text.

A deferred trigger or transactional service check must guarantee the base row exists before the item is committed. The partial unique index prevents a second base row.

---

## 9. Integrity Rules and Database Enforcement

### 9.1 Immutability and reversal

- Posted documents (`purchase_invoices`, `sales_invoices`, `purchase_returns`, `sales_returns`, `stock_transfers`, `repack_orders`, `payments`, `expenses`) reject updates/deletes to business fields after `posted_at`.
- `posted_at` must be null for `DRAFT` and non-null for `POSTED` on every posting document.
- Allowed post-posting changes are limited to derived balances (`paid_amount`, `current_balance`, `remaining_qty`) through their approved flows.
- Corrections are new documents/ledger rows. Original rows remain intact. Transfer and repack reversals use their `reverses_*_id` self-FK; invoice corrections use returns/credit documents. Since migration `0007`, payment and expense reversals use `reverses_payment_id`/`reverses_expense_id` and mirrored allocation reversals (`reverses_allocation_id`).
- `stock_movements`, `treasury_transactions`, and since migration `0007` `payment_allocations` are append-only. Posted-payment allocations cannot be added later; database roles must deny `UPDATE`/`DELETE` and triggers enforce it even if application code is bypassed.
- Every reversal is single-level: a reversal payment, expense, allocation, stock movement, or treasury transaction cannot be reversed again; a unique partial index on the self-FK enforces one reversal per original row.

### 9.2 Stock movement consistency

- Every `stock_movements` row locks its `inventory_batches` row before insert/update of `remaining_qty`.
- `balance_after` must equal the locked layer’s prior `remaining_qty + qty_change`.
- `remaining_qty >= 0`. The old `remaining_qty <= initial_qty` upper bound was removed by migration `0007` so controlled positive adjustments can increase stock on an existing layer; `initial_qty` remains immutable.
- `warehouse_id` and `item_id` must match the referenced batch.
- The movement’s `movement_type` and sign must agree:

| Movement type                                                                                                      | Sign     |
| ------------------------------------------------------------------------------------------------------------------ | -------- |
| `OPENING_BALANCE`, `PURCHASE_IN`, `SALES_RETURN_IN`, `TRANSFER_IN`, `REPACK_IN`, `ADJUSTMENT_IN`, `REVERSAL_IN`    | positive |
| `PURCHASE_RETURN_OUT`, `SALES_OUT`, `TRANSFER_OUT`, `REPACK_OUT`, `REPACK_WASTE`, `ADJUSTMENT_OUT`, `REVERSAL_OUT` | negative |

### 9.3 FEFO allocation

Eligible layers:

```sql
status = 'ACTIVE'
AND remaining_qty > 0
AND (expiry_date IS NULL OR expiry_date >= current_date)
```

Ordering:

```text
expiry_date ASC NULLS LAST,
received_at ASC,
id ASC
```

Procedure:

1. Lock the document header.
2. Select eligible layers for the warehouse/item in FEFO order with `FOR UPDATE`.
3. Allocate in order, never exceeding each layer’s `remaining_qty`.
4. Insert `sales_invoice_item_batches` (or transfer/repack allocation rows).
5. Insert one `stock_movements` row per layer allocation.
6. Decrement each locked layer.
7. Fail the whole transaction if demand cannot be met.

Expired/quarantined stock is not allocated without an explicit override permission and an audit record. Do not use `FOR UPDATE SKIP LOCKED` for user-facing allocation.

### 9.4 Posting flows

| Document         | Posting effects                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purchase invoice | Create/activate layers; insert `PURCHASE_IN`; set line `batch_id` and costs; update party payable; set `posted_at`.                                                                                                                                                                                                                                         |
| Purchase return  | Insert `PURCHASE_RETURN_OUT`; reduce layer; reverse the original effective base cost and adjust payable/party balance.                                                                                                                                                                                                                                      |
| Sales invoice    | FEFO allocate; insert `SALES_OUT`; insert item-batch rows; compute `total_cogs`; update party receivable.                                                                                                                                                                                                                                                   |
| Sales return     | Insert `SALES_RETURN_IN`; restock to the original usable batch or a fallback new layer at the original item-batch unit cost; reduce the customer receivable by the original sale value of returned quantities; do not mutate the original invoice.                                                                                                            |
| Stock transfer   | Insert `TRANSFER_OUT` then `TRANSFER_IN`; create destination layer if needed; no cost change.                                                                                                                                                                                                                                                               |
| Repack           | Consume input layers (`REPACK_OUT`), create output layers (`REPACK_IN`), post `REPACK_WASTE` if input base qty exceeds output base qty; allocate cost.                                                                                                                                                                                                      |
| Payment          | Lock account; insert treasury transaction; update account balance; update allocated invoices’ `paid_amount`; update party balance.                                                                                                                                                                                                                          |
| Expense          | Lock account; insert treasury transaction; update account balance.                                                                                                                                                                                                                                                                                          |
| Payment reversal | Under the original payment lock: create an opposite-direction linked payment, mirror its allocations with `reverses_allocation_id`, reverse procurement/sales invoice `paid_amount`, insert an opposite linked treasury transaction, adjust account and party balance, mark reversal `POSTED`, and write a `PAYMENT_REVERSAL` audit row in one transaction. |
| Expense reversal | Under the original expense lock: create a linked expense, insert an opposite `CASH_IN` treasury transaction, update account balance, mark the reversal `POSTED`, and write an `EXPENSE_REVERSAL` audit row in one transaction.                                                                                                                              |
| Stock adjustment | Lock the batch; validate warehouse/item/batch ownership and UoM conversion; compute the signed quantity and balance; write a `STOCK_ADJUSTMENT` audit row with reason and quantities; insert the `ADJUSTMENT_IN`/`ADJUSTMENT_OUT` movement whose `STOCK_ADJUSTMENT` reference must match that audit row.                                                    |

For `repack_order_lines`, `batch_id` is nullable for output lines while the order is `DRAFT`; it becomes required when `POSTED`. This is the only intended nullability exception in that column.

### 9.5 Polymorphic reference validation

`stock_movements.ref_type/ref_id`, `treasury_transactions.ref_type/ref_id`, and `payment_allocations.invoice_type/invoice_id` are polymorphic. The database cannot use a normal FK, so implement a trigger/function:

- `ref_type` must be in the allowlist.
- `ref_id` must exist in the mapped table for that type.
- For `PURCHASE_INVOICE`/`SALES_INVOICE`/returns/transfers/repack/payment/expense, the document must be `POSTED` at the time the ledger row is committed.
- `OPENING_BALANCE` and `MANUAL_ADJUSTMENT` may allow a null `ref_id` only when the corresponding business flow records an auditable source; otherwise require an id.
- `payment_allocations` must enforce invoice type, document status, party compatibility, direction, and amount as in §5.24.
- `STOCK_ADJUSTMENT` movements require a matching audit row as described in §9.6; the trigger compares batch, item, warehouse, movement type, signed `qty_change`, actor, and a non-empty reason.
- Truncation/deletion of a referenced document must be blocked by the normal FK or by the trigger; posted documents cannot be deleted anyway.

### 9.6 Implemented reversal and adjustment flows (migration `0007`)

- **Payment reversal:** `POST /treasury/payments/:paymentId/reverse` (optional `createdBy` fallback; `notes`) reverses a `POSTED`, not-yet-reversed payment exactly once. The schema adds `payments.reverses_payment_id` (self-FK, non-self check, partial unique index), `expenses.reverses_expense_id`, and `payment_allocations.reverses_allocation_id`. Reversal validation triggers require a posted original, opposite direction for payments, same account/amount (and party for payments), no reversal-of-reversal, mirrored allocations, and only allocations on the matching reversal payment.
- **Expense reversal:** `POST /treasury/expenses/:expenseId/reverse` (optional `createdBy` fallback; `notes`) reverses a `POSTED`, not-yet-reversed expense exactly once with the same account and amount, inserting the linked `CASH_IN` treasury row.
- **Stock adjustment:** `POST /inventory/stock/adjustments` accepts `warehouseId`, `itemId`, `batchId`, `movementType` (`ADJUSTMENT_IN` or `ADJUSTMENT_OUT`), positive decimal `quantity`, optional `uomId` for base-UoM conversion, non-empty `reason`, and optional `createdBy` fallback. The service locks the batch, verifies warehouse/item ownership, rejects negative resulting stock, writes the audit row first, then inserts the movement. `ADJUSTMENT_OUT` is bounded by current batch balance; `ADJUSTMENT_IN` may take `remaining_qty` above `initial_qty`.
- **Actor and audit:** All audited mutations use the transactional actor context when present, falling back to an optional DTO `createdBy`. Audit rows are inserted through the same transaction client. Audit entity types include `payment`, `payment_allocation`, `expense`, `purchase_invoice`, `purchase_return`, `sales_invoice`, `sales_return`, `stock_movement`, and `stock_adjustment`; actions cover create/post/allocation/movement flows plus `PAYMENT_REVERSAL`, `EXPENSE_REVERSAL`, and `STOCK_ADJUSTMENT`.
- **Append-only enforcement:** `payment_allocations` rejects `UPDATE`/`DELETE` and rejects inserts once the owning payment is `POSTED`; reversal allocations are inserted while the new reversal payment is still a draft and before it is marked posted. Stock movements and treasury transactions remain insert-only, with single-level reversal links.
- **Reference integrity:** `validate_stock_movement_ref()` requires posted source documents for purchase/sales/returns/transfers/repacks and validates stock-adjustment references against the matching audit row. `apply_stock_movement()` validates signs, reversal links, and locked batch balance atomically.

### 9.7 Financial rules

- `total_amount`, `paid_amount`, `amount`, `allocated_amount`, `line_total`, `line_cogs`, `current_balance`, and `amount_signed` are `numeric`, never float.
- `paid_amount <= total_amount` on invoices.
- The sum of allocations per payment is `<= payment.amount`.
- A payment allocation direction must match the invoice type.
- An invoice’s `paid_amount` equals the sum of posted allocations; reconciliation queries must detect drift.
- `parties.current_balance` and `financial_accounts.current_balance` are materialized; they must be updated in the same transaction as the ledger insert and must be lock-protected.
- No tax, discount, FX, or multi-currency columns exist in Phase 1. Do not invent them in line tables; add them as a separate approved schema change.

### 9.8 Quantity constraints

- `base_qty > 0` on all document lines.
- `entered_qty > 0` on all document lines.
- `qty_change <> 0`.
- `remaining_qty >= 0`; positive adjustments may make `remaining_qty > initial_qty`.
- `conversion_factor > 0`.
- `allocated_amount > 0`.
- `unit_price`, `unit_sell_price`, `unit_cost`, `unit_cost_price`, `effective_base_cost`, `cost_snapshot`, `allocated_landed_cost`, `line_cogs`, and `line_total` are `>= 0`.
- `credit_limit >= 0` when present.
- `expiry_date >= production_date` when both are present.

### 9.9 Return and transfer guards

- `stock_transfers.from_warehouse_id <> to_warehouse_id`.
- A transfer source batch must be in the source warehouse and match the item; destination batch must be in the destination warehouse and match the item.
- A purchase return line must reference a line on the same purchase invoice; cumulative returned base qty cannot exceed purchased base qty minus prior posted returns.
- A sales return line must reference an item-batch allocation on the same sales invoice; cumulative returned base qty including all lines in the return and prior posted returns cannot exceed the allocation’s sold base qty.
- A repack input and output must be in the order’s warehouse; input and output UoMs must belong to their respective items.
- A repack output quantity may not exceed the input quantity after accounting for approved wastage treatment.

---

## 10. Index Plan

At minimum:

```sql
-- FEFO
CREATE INDEX idx_inventory_batches_fefo
  ON inventory_batches (
    warehouse_id, item_id, expiry_date ASC NULLS LAST, received_at ASC, id ASC
  )
  INCLUDE (remaining_qty, unit_cost)
  WHERE remaining_qty > 0 AND status = 'ACTIVE';

-- One base UoM per item
CREATE UNIQUE INDEX uq_item_uoms_one_base
  ON item_uoms (item_id) WHERE is_base;

-- Item UoM uniqueness
CREATE UNIQUE INDEX uq_item_uoms_item_uom
  ON item_uoms (item_id, uom_id);

-- Barcode uniqueness
CREATE UNIQUE INDEX uq_item_uoms_barcode
  ON item_uoms (barcode) WHERE barcode IS NOT NULL;

-- Item lookup
CREATE INDEX idx_items_category ON items (category_id);
CREATE INDEX idx_items_base_uom ON items (base_uom_id);
CREATE INDEX idx_items_active ON items (is_active) WHERE is_active;

-- Batch lookup
CREATE INDEX idx_inventory_batches_item_lot
  ON inventory_batches (item_id, batch_number);
CREATE INDEX idx_inventory_batches_warehouse_item_status
  ON inventory_batches (warehouse_id, item_id, status);

-- Ledgers
CREATE INDEX idx_stock_movements_batch_time
  ON stock_movements (batch_id, created_at DESC);
CREATE INDEX idx_stock_movements_item_warehouse_time
  ON stock_movements (item_id, warehouse_id, created_at DESC);
CREATE INDEX idx_stock_movements_ref
  ON stock_movements (ref_type, ref_id);
CREATE UNIQUE INDEX uq_stock_movements_source_line
  ON stock_movements (ref_type, ref_id, source_line_id, movement_type, batch_id)
  WHERE source_line_id IS NOT NULL;

CREATE UNIQUE INDEX uq_stock_movements_reversal
  ON stock_movements (reverses_movement_id)
  WHERE reverses_movement_id IS NOT NULL;

CREATE INDEX idx_treasury_account_time
  ON treasury_transactions (account_id, created_at DESC);
CREATE INDEX idx_treasury_ref
  ON treasury_transactions (ref_type, ref_id);

CREATE UNIQUE INDEX uq_treasury_reversal
  ON treasury_transactions (reverses_transaction_id)
  WHERE reverses_transaction_id IS NOT NULL;

CREATE UNIQUE INDEX uq_treasury_ref_no_line
  ON treasury_transactions (ref_type, ref_id, txn_type)
  WHERE source_line_id IS NULL AND ref_id IS NOT NULL;

-- Document lookups
CREATE INDEX idx_purchase_invoices_supplier_date
  ON purchase_invoices (supplier_id, invoice_date);
CREATE INDEX idx_sales_invoices_customer_date
  ON sales_invoices (customer_id, invoice_date);
CREATE INDEX idx_payments_party_date
  ON payments (party_id, payment_date);
CREATE INDEX idx_expenses_account_date
  ON expenses (account_id, expense_date);

-- Reversal documents
CREATE UNIQUE INDEX uq_stock_transfers_reversal
  ON stock_transfers (reverses_transfer_id)
  WHERE reverses_transfer_id IS NOT NULL;
CREATE UNIQUE INDEX uq_repack_orders_reversal
  ON repack_orders (reverses_repack_order_id)
  WHERE reverses_repack_order_id IS NOT NULL;
CREATE UNIQUE INDEX uq_payments_reversal
  ON payments (reverses_payment_id)
  WHERE reverses_payment_id IS NOT NULL;
CREATE UNIQUE INDEX uq_expenses_reversal
  ON expenses (reverses_expense_id)
  WHERE reverses_expense_id IS NOT NULL;

-- Allocations
CREATE UNIQUE INDEX uq_payment_allocations_payment_invoice
  ON payment_allocations (payment_id, invoice_type, invoice_id);
CREATE UNIQUE INDEX uq_payment_allocations_reversal
  ON payment_allocations (reverses_allocation_id)
  WHERE reverses_allocation_id IS NOT NULL;
CREATE INDEX idx_payment_allocations_invoice
  ON payment_allocations (invoice_type, invoice_id);
CREATE UNIQUE INDEX uq_sales_item_batches_line_batch
  ON sales_invoice_item_batches (sales_invoice_item_id, batch_id);

-- Audit
CREATE INDEX idx_audit_entity_time
  ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_user_time
  ON audit_logs (user_id, created_at DESC);

-- Idempotency
CREATE UNIQUE INDEX uq_idempotency_scope_key
  ON idempotency_keys (scope, key);
```

Rules:

- Match index order to query predicates and ordering; do not wrap indexed columns in functions.
- Use partial indexes where they keep hot indexes small.
- Validate hot paths with `EXPLAIN (ANALYZE, BUFFERS)`.
- Avoid N+1 queries: use `= ANY($1::uuid[])` and batch hydration.
- Use keyset pagination, not large offsets.
- Select explicit columns only.

---

## 11. Transactions, Locking, and Idempotency

### 11.1 Transaction boundary

- Every posting/payment/reversal/adjustment runs in one transaction through `TransactionRunner`.
- `READ COMMITTED` is the default. Use `REPEATABLE READ` or `SERIALIZABLE` only for a documented use case that requires it.
- No network/file I/O inside the transaction.
- Bound retries to 3 attempts with jittered backoff for deadlock/serialization failures; retry the entire transaction body.
- If any line fails validation, roll back the entire document; never partially post.

### 11.2 Deterministic lock order

Use this global order for multi-resource transactions:

1. Document headers, sorted by document type then `id`.
2. `parties` rows, sorted by `id`.
3. `financial_accounts` rows, sorted by `id`.
4. `inventory_batches` rows in FEFO order (`expiry_date`, `received_at`, `id`).
5. `roles`/`users` only when the operation actually changes them.

For stock-only postings, skip steps 2–3. For treasury-only postings, skip step 4. Never acquire locks in a different order in another code path.

### 11.3 Specific locks

- FEFO: `SELECT ... FOR UPDATE` on candidate layers before reading quantities.
- Treasury: `SELECT ... FOR UPDATE` on the account before checking/updating balance.
- Invoice payment allocation: lock the invoice header before changing `paid_amount`.
- Party balance: lock the party row before changing `current_balance`.
- Do not use `FOR UPDATE SKIP LOCKED` for user-facing stock allocation.
- Lock only rows that are needed.

### 11.4 Idempotency

- Every critical mutation accepts an idempotency key (`Idempotency-Key` header or equivalent client request id).
- Insert the claim into `idempotency_keys` in the **same transaction** as the posting; handler failures roll back the claim with the mutation, allowing a same-key retry.
- On duplicate `(scope, key)`: replay a `COMPLETED` result, reject a fresh `IN_PROGRESS` claim, or atomically reclaim a legacy `FAILED` row or an `IN_PROGRESS` lease older than 5 minutes.
- If the same key arrives with a different canonical request hash, reject with a conflict.
- Ledger unique constraints provide a second line of defense against duplicate posting.
- Async jobs and webhooks use the same mechanism.

### 11.5 Document numbering

- Use a PostgreSQL sequence per document type (or a locked counter row) to generate `doc_no`.
- Never use `SELECT max(doc_no) + 1`.
- Apply a stable format such as `PI-000001`, `SI-000001`, `TR-000001`, `RP-000001`, `PAY-000001`, `EXP-000001`.
- Number generation must be atomic with the document insert; gaps are acceptable, duplicates are not.

---

## 12. Audit and Observability

- Audit every create/update/post/reverse/delete of business data, authentication events, permission changes, and failed posting attempts.
- `audit_logs` is append-only and has no FK on `user_id`.
- Redact secrets, password hashes, tokens, and sensitive account data from `old_values`/`new_values`.
- Record `created_by` on every business document and ledger row.
- Record `posted_at` for every posted document.
- Keep `stock_movements` and `treasury_transactions` immutable; audit is the place for actor/context metadata.
- Reconciliation jobs should verify:
  - `inventory_batches.remaining_qty` vs movement sums;
  - `financial_accounts.current_balance` vs treasury sums;
  - `parties.current_balance` vs invoice/return/payment sums;
  - invoice `paid_amount` vs posted allocation sums;
  - `sales_invoices.total_cogs` vs item-batch `line_cogs` sums.

---

## 13. Resolved Ambiguities and Required Changes

| #   | Finding                                                                     | Resolution                                                                                                                                                                                 |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `ARCHITECTURE.md` says `stock_layers`; the ERD says `inventory_batches`.    | `inventory_batches` is the stock-layer table. Treat `stock_layers` as a conceptual alias only.                                                                                             |
| 2   | Many tables lack timestamps.                                                | Add `created_at`/`updated_at`; add `posted_at` to posting documents.                                                                                                                       |
| 3   | FEFO has no receipt time.                                                   | Add `inventory_batches.received_at`; use it as the tiebreaker.                                                                                                                             |
| 4   | `items.category_id` nullability unclear.                                    | Make it `NOT NULL`; seed `UNCATEGORIZED` if necessary.                                                                                                                                     |
| 5   | No guarantee of exactly one base UoM row.                                   | Add partial unique index plus trigger/service validation.                                                                                                                                  |
| 6   | `batch_number` visually suggests a unique lot, but it is not a key.         | It is required but not globally unique; multiple layers may share a lot.                                                                                                                   |
| 7   | `payment_allocations` has no DB FK.                                         | Add trigger validation for invoice existence/type/status/party/direction and amount.                                                                                                       |
| 8   | `stock_movements`/`treasury_transactions` polymorphic refs are unvalidated. | Add allowlist trigger and posted-document checks.                                                                                                                                          |
| 9   | No reversal links.                                                          | Migration `0007` adds ledger/document reversal refs, including payment/expense/allocation/stock-movement reversal links with partial unique indexes and validation triggers (§9.6).        |
| 10  | No idempotency storage.                                                     | Add `idempotency_keys`; claim in the posting transaction.                                                                                                                                  |
| 11  | `repack_order_lines.batch_id` cannot be non-null for draft outputs.         | Allow null for `OUTPUT` in `DRAFT`; require at posting.                                                                                                                                    |
| 12  | Wastage has no dedicated column.                                            | Derive `sum(inputs) - sum(outputs)` and post `REPACK_WASTE`.                                                                                                                               |
| 13  | `paid_amount` is stored but derived.                                        | Treat as a materialized cache updated only by payment allocation; reconcile regularly.                                                                                                     |
| 14  | Enum values are undefined.                                                  | Freeze the domains in §7.                                                                                                                                                                  |
| 15  | No tax/discount/FX/multi-tenancy columns.                                   | Out of Phase 1 scope; add only through a separate approved schema change.                                                                                                                  |
| 16  | `audit_logs.user_id` as FK would break append-only history.                 | No FK; store the id and validate on write.                                                                                                                                                 |
| 17  | `financial_accounts.currency` could imply multi-currency.                   | Phase 1 is EGP-only; keep the column but validate `EGP`.                                                                                                                                   |
| 18  | No separate stock-adjustment header table.                                  | Use `STOCK_ADJUSTMENT` ref type with an auditable adjustment request recorded in `audit_logs` and validated by trigger; adding a dedicated `stock_adjustments` table is a future decision. |
| 19  | Positive stock adjustments can exceed the original layer `initial_qty`.     | Migration `0007` removes the `remaining_qty <= initial_qty` table/trigger check; `remaining_qty >= 0`, immutability of `initial_qty`, and ledger-only balance updates remain enforced.     |

---

## 14. Out of Scope / Future Decisions

The following are intentionally not added in Phase 1 because they are absent from the ERD or require product decisions:

- Multi-tenancy / `tenant_id`.
- Multi-currency and FX rates.
- Taxes, discounts, and pricing rules.
- Customer/supplier addresses and contacts beyond `phone`.
- Purchase orders, goods-received notes, and three-way matching.
- Sales orders, quotations, and delivery notes.
- Stock reservations and backorders.
- Lot attribute/quality-control tables.
- Weight capture and weight-based landed-cost allocation (the enum value exists but must remain disabled until weight data exists).
- Dedicated stock-adjustment and stock-count header tables (the migration `0007` adjustment flow is audit-backed via `audit_logs`).
- Approval workflows and posting periods.
- Soft-deleted masters; use `is_active` instead.
- Return disposition/restock-quality fields beyond the chosen destination layer.
- Partitioning of audit/ledger tables beyond the optional audit-month partition.

Any of these requires a new reviewed specification and migration; do not smuggle them into Phase 1 tables.

---

## 15. Implementation Guardrails

1. **No floating-point math.** Use `numeric` in PostgreSQL and `DecimalMath` in TypeScript.
2. **No mixed UoMs.** Persist only base-UoM quantities in stock and document base columns.
3. **No mutable ledgers.** `stock_movements`, `treasury_transactions`, and `payment_allocations` are append-only; posted-payment allocations cannot be added later.
4. **No mutation of posted documents.** Post once; reverse with a new document linked by its reversal FK, at most once.
5. **No unlocked FEFO.** Lock candidate layers, allocate, insert movements, decrement, commit.
6. **No unlocked balances.** Lock accounts, parties, and invoice headers before changing materialized balances.
7. **No duplicate postings.** Use idempotency keys plus ledger uniqueness.
8. **No ambiguous polymorphic references.** Validate every `*_type + *_id` pair by trigger/allowlist.
9. **No orphan payment allocations.** Validate invoice existence, status, party, and direction.
10. **No unbounded queries.** Use composite indexes, batched lookups, and keyset pagination.
11. **No schema additions outside this spec.** Any new column/table needs a reviewed migration and an update to this document.
12. **No destructive migrations.** Never rewrite append-only history; make migrations reversible.
13. **No unaudited reversals/adjustments.** Reversal and stock-adjustment writes record the authoritative actor and an audit row in the same transaction; stock-adjustment movement references must match that audit row.

---

## 16. Review Checklist

Before implementation is considered ready:

- [ ] All 29 ERD tables exist with the columns and nullability above.
- [ ] All required additions (`timestamps`, `posted_at`, reversal refs, `received_at`, `source_line_id`, `idempotency_keys`) are reviewed.
- [ ] Enum domains in §7 are accepted or explicitly revised.
- [ ] Every FK has the stated delete/update behavior.
- [ ] Base-UoM partial unique index and validation are implemented.
- [ ] FEFO index and lock protocol are implemented.
- [ ] Append-only grants/triggers are implemented for both ledgers.
- [ ] Payment allocation and polymorphic-reference triggers are implemented.
- [ ] Posted-document immutability is enforced.
- [ ] Idempotency is enforced at the service and database levels.
- [ ] Reconciliation queries for inventory, treasury, party balances, paid amounts, and COGS are defined.
- [ ] No migration or ORM code is added as part of this specification-only change.

---

## 17. Arabic Summary

انتهت مراجعة مخطط قاعدة البيانات المكوّن من 29 جدولًا ومطابقته مع مخطط Mermaid وصورة ERD. لا توجد جداول أو أعمدة موجودة في أحد المخططين وغائبة عن الآخر. تحدد هذه الوثيقة القواعد النهائية للتنفيذ، وأهمها: استخدام `inventory_batches` كطبقات مخزون FEFO، وإضافة `received_at` وزمن الإنشاء والتحديث، ومنع تعديل المستندات بعد ترحيلها، وجعل دفترَي المخزون والخزينة append-only، وإلزام وحدة قياس أساسية واحدة لكل صنف، وتثبيت دقة الأرقام المالية والكميات، والتحقق من المراجع متعددة الأنواع والدفعات عبر triggers، وإضافة مفاتيح idempotency، وتحديد ترتيب الأقفال لمنع التعارضات. الوثيقة لا تتضمن أي migrations أو كود تنفيذي؛ الخطوة التالية هي مراجعتها ثم تنفيذ المخطط في تغيير منفصل.
