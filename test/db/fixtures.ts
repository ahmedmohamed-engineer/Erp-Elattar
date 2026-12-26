import { randomUUID } from 'node:crypto';
import type { PoolClient, QueryResultRow } from 'pg';
import { defaultPermissionsForRole, isPermission } from '../../src/common/auth/permissions';
import type { StockMovementRecord } from '../../src/modules/inventory/inventory.types';
import type { IntegrationDatabase } from './harness';

export function requireRow<T>(rows: readonly T[], label: string): T {
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`Expected a row for ${label}`);
  }
  return row;
}

export interface SeededActor {
  roleId: string;
  userId: string;
  roleCode: string;
  username: string;
}

export interface SeedActorOptions {
  roleCode?: string;
  username?: string;
  permissions?: string[];
  isActive?: boolean;
  passwordHash?: string;
}

export async function seedActor(
  db: IntegrationDatabase,
  options: SeedActorOptions = {},
): Promise<SeededActor> {
  const roleCode = options.roleCode ?? 'admin';
  const username = options.username ?? `user_${roleCode}`;
  const permissions =
    options.permissions === undefined
      ? [...defaultPermissionsForRole(roleCode)]
      : options.permissions;
  for (const permission of permissions) {
    if (!isPermission(permission)) {
      throw new Error(`Unknown test permission: ${permission}`);
    }
  }

  const role = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO roles (code, name_ar, permissions)
     VALUES ($1, $1, $2)
     ON CONFLICT (code) DO UPDATE
       SET permissions = CASE
         WHEN $3::boolean THEN EXCLUDED.permissions
         ELSE roles.permissions
       END
     RETURNING id`,
    [roleCode, permissions, options.permissions !== undefined],
  );
  const roleRow = requireRow(role.rows, 'role');

  const user = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO users (role_id, username, password_hash, full_name, is_active)
     VALUES ($1, $2, $3, $2, $4)
     RETURNING id`,
    [roleRow.id, username, options.passwordHash ?? 'not-used-in-tests', options.isActive ?? true],
  );

  return {
    roleId: roleRow.id,
    userId: requireRow(user.rows, 'user').id,
    roleCode,
    username,
  };
}

export interface SeedOpeningStockInput {
  warehouseId: string;
  itemId: string;
  quantity: string;
  unitCost: string;
  batchNumber: string;
  createdBy: string;
  productionDate?: string | null;
  expiryDate?: string | null;
}

export interface SeededOpeningStock extends StockMovementRecord {
  openingBalanceId: string;
  openingBalanceStockLineId: string;
}

export async function seedOpeningStock(
  db: IntegrationDatabase,
  input: SeedOpeningStockInput,
): Promise<SeededOpeningStock> {
  return db.withClient(async (client: PoolClient) => {
    await client.query('BEGIN');
    try {
      const openingBalance = await client.query<{ id: string } & QueryResultRow>(
        `INSERT INTO opening_balances (effective_date, status, created_by)
         VALUES (CURRENT_DATE, 'POSTED', $1)
         RETURNING id`,
        [input.createdBy],
      );
      const openingBalanceId = requireRow(openingBalance.rows, 'opening balance document').id;

      const batch = await client.query<{ id: string } & QueryResultRow>(
        `INSERT INTO inventory_batches
           (warehouse_id, item_id, batch_number, unit_cost, initial_qty,
            remaining_qty, production_date, expiry_date)
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7)
         RETURNING id`,
        [
          input.warehouseId,
          input.itemId,
          input.batchNumber,
          input.unitCost,
          input.quantity,
          input.productionDate ?? null,
          input.expiryDate ?? null,
        ],
      );
      const batchId = requireRow(batch.rows, 'opening stock batch').id;

      const item = await client.query<{ base_uom_id: string } & QueryResultRow>(
        'SELECT base_uom_id FROM items WHERE id = $1',
        [input.itemId],
      );
      const uomId = requireRow(item.rows, 'opening stock item').base_uom_id;
      const lineId = randomUUID();

      const movement = await client.query<
        (Omit<StockMovementRecord, 'createdAt'> & { createdAt: Date | string }) & QueryResultRow
      >(
        `INSERT INTO stock_movements
           (warehouse_id, item_id, batch_id, movement_type, ref_type, ref_id,
            qty_change, cost_snapshot, balance_after, created_by, source_line_id)
         VALUES ($1, $2, $3, 'OPENING_BALANCE', 'OPENING_BALANCE', $4, $5, $6, 0, $7, $8)
         RETURNING id::text AS id,
                   warehouse_id::text AS "warehouseId",
                   item_id::text AS "itemId",
                   batch_id::text AS "batchId",
                   movement_type::text AS "movementType",
                   ref_type::text AS "refType",
                   ref_id::text AS "refId",
                   qty_change::text AS "qtyChange",
                   cost_snapshot::text AS "costSnapshot",
                   balance_after::text AS "balanceAfter",
                   created_by::text AS "createdBy",
                   source_line_id::text AS "sourceLineId",
                   reverses_movement_id::text AS "reversesMovementId",
                   created_at AS "createdAt"`,
        [
          input.warehouseId,
          input.itemId,
          batchId,
          openingBalanceId,
          input.quantity,
          input.unitCost,
          input.createdBy,
          lineId,
        ],
      );
      const movementRow = requireRow(movement.rows, 'opening stock movement');

      await client.query(
        `INSERT INTO opening_balance_stock_lines
           (id, opening_balance_id, line_no, warehouse_id, item_id, batch_id, uom_id,
            entered_qty, base_qty, unit_cost, movement_id)
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $7, $8, $9)`,
        [
          lineId,
          openingBalanceId,
          input.warehouseId,
          input.itemId,
          batchId,
          uomId,
          input.quantity,
          input.unitCost,
          movementRow.id,
        ],
      );

      await client.query('COMMIT');
      return {
        ...movementRow,
        createdAt:
          movementRow.createdAt instanceof Date
            ? movementRow.createdAt
            : new Date(movementRow.createdAt),
        openingBalanceId,
        openingBalanceStockLineId: lineId,
      };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
}

export async function seedUom(
  db: IntegrationDatabase,
  input: { code: string; dimension?: 'MASS' | 'VOLUME' | 'COUNT' | 'LENGTH' },
): Promise<string> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO units_of_measure (code, name_ar, dimension)
     VALUES ($1, $1, $2)
     RETURNING id`,
    [input.code, input.dimension ?? 'COUNT'],
  );
  return requireRow(result.rows, 'uom').id;
}

export async function seedCategory(
  db: IntegrationDatabase,
  input: { code: string },
): Promise<string> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO categories (code, name_ar)
     VALUES ($1, $1)
     RETURNING id`,
    [input.code],
  );
  return requireRow(result.rows, 'category').id;
}

export interface SeededItem {
  itemId: string;
  baseUomId: string;
  baseItemUomId: string;
}

export async function seedItem(
  db: IntegrationDatabase,
  input: {
    categoryId: string;
    baseUomId: string;
    sku: string;
    itemType?: 'STOCKED' | 'NON_STOCKED' | 'SERVICE';
  },
): Promise<SeededItem> {
  return db.withClient(async (client: PoolClient) => {
    await client.query('BEGIN');
    try {
      const item = await client.query<{ id: string } & QueryResultRow>(
        `INSERT INTO items (category_id, base_uom_id, sku, name_ar, item_type)
         VALUES ($1, $2, $3, $3, $4)
         RETURNING id`,
        [input.categoryId, input.baseUomId, input.sku, input.itemType ?? 'STOCKED'],
      );
      const itemRow = requireRow(item.rows, 'item');

      const itemUom = await client.query<{ id: string } & QueryResultRow>(
        `INSERT INTO item_uoms (item_id, uom_id, conversion_factor, is_base)
         VALUES ($1, $2, 1, true)
         RETURNING id`,
        [itemRow.id, input.baseUomId],
      );
      const itemUomRow = requireRow(itemUom.rows, 'base item_uom');

      await client.query('COMMIT');
      return {
        itemId: itemRow.id,
        baseUomId: input.baseUomId,
        baseItemUomId: itemUomRow.id,
      };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
}

export async function seedAltItemUom(
  db: IntegrationDatabase,
  input: { itemId: string; uomId: string; conversionFactor: string },
): Promise<{ itemUomId: string }> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO item_uoms (item_id, uom_id, conversion_factor, is_base)
     VALUES ($1, $2, $3, false)
     RETURNING id`,
    [input.itemId, input.uomId, input.conversionFactor],
  );
  return { itemUomId: requireRow(result.rows, 'alt item_uom').id };
}

export async function seedWarehouse(
  db: IntegrationDatabase,
  input: { code: string; nameAr?: string } = { code: 'WH1' },
): Promise<string> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO warehouses (code, name_ar)
     VALUES ($1, $2)
     RETURNING id`,
    [input.code, input.nameAr ?? input.code],
  );
  return requireRow(result.rows, 'warehouse').id;
}

export async function seedParty(
  db: IntegrationDatabase,
  input: {
    code: string;
    type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
    name?: string;
    currentBalance?: string;
  },
): Promise<string> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO parties (code, type, name, current_balance)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [input.code, input.type, input.name ?? input.code, input.currentBalance ?? '0'],
  );
  return requireRow(result.rows, 'party').id;
}

export async function seedFinancialAccount(
  db: IntegrationDatabase,
  input: {
    code: string;
    nameAr?: string;
    type?: 'CASH' | 'BANK' | 'WALLET' | 'SAFE' | 'OTHER';
  },
): Promise<string> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO financial_accounts (code, name_ar, type)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [input.code, input.nameAr ?? input.code, input.type ?? 'CASH'],
  );
  return requireRow(result.rows, 'financial_account').id;
}

export async function seedPostedSalesInvoiceRef(
  db: IntegrationDatabase,
  input: {
    warehouseId: string;
    createdBy: string;
    customerId?: string;
    totalAmount?: string;
  },
): Promise<string> {
  const result = await db.query<{ id: string } & QueryResultRow>(
    `INSERT INTO sales_invoices
       (customer_id, warehouse_id, sale_channel, invoice_date, status,
        total_amount, created_by, posted_at)
     VALUES ($1, $2, 'RETAIL', CURRENT_DATE, 'POSTED', $3, $4, now())
     RETURNING id`,
    [input.customerId ?? null, input.warehouseId, input.totalAmount ?? '0.0000', input.createdBy],
  );
  return requireRow(result.rows, 'posted sales invoice').id;
}

export async function seedPostedPurchaseReturnRef(
  db: IntegrationDatabase,
  input: { supplierId: string; warehouseId: string; createdBy: string },
): Promise<{ purchaseInvoiceId: string; purchaseReturnId: string }> {
  return db.withClient(async (client: PoolClient) => {
    await client.query('BEGIN');
    try {
      const invoice = await client.query<{ id: string } & QueryResultRow>(
        `INSERT INTO purchase_invoices
           (supplier_id, warehouse_id, invoice_date, status, total_amount, created_by, posted_at)
         VALUES ($1, $2, CURRENT_DATE, 'POSTED', 0, $3, now())
         RETURNING id`,
        [input.supplierId, input.warehouseId, input.createdBy],
      );
      const invoiceRow = requireRow(invoice.rows, 'posted purchase invoice');

      const purchaseReturn = await client.query<{ id: string } & QueryResultRow>(
        `INSERT INTO purchase_returns
           (purchase_invoice_id, return_date, status, total_amount, created_by, posted_at)
         VALUES ($1, CURRENT_DATE, 'POSTED', 0, $2, now())
         RETURNING id`,
        [invoiceRow.id, input.createdBy],
      );
      const returnRow = requireRow(purchaseReturn.rows, 'posted purchase return');

      await client.query('COMMIT');
      return {
        purchaseInvoiceId: invoiceRow.id,
        purchaseReturnId: returnRow.id,
      };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
}
