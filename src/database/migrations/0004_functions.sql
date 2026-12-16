CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION reject_ledger_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '55000';
END;
$$;

CREATE FUNCTION guard_inventory_batch_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.remaining_qty <> 0 THEN
      RAISE EXCEPTION 'Cannot delete inventory batch % while it has remaining stock', OLD.id
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
     OR NEW.item_id IS DISTINCT FROM OLD.item_id
     OR NEW.batch_number IS DISTINCT FROM OLD.batch_number
     OR NEW.unit_cost IS DISTINCT FROM OLD.unit_cost
     OR NEW.initial_qty IS DISTINCT FROM OLD.initial_qty
     OR NEW.production_date IS DISTINCT FROM OLD.production_date
     OR NEW.expiry_date IS DISTINCT FROM OLD.expiry_date
     OR NEW.received_at IS DISTINCT FROM OLD.received_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Posted inventory batch % business fields are immutable', OLD.id
      USING ERRCODE = '55000';
  END IF;

  IF NEW.remaining_qty IS DISTINCT FROM OLD.remaining_qty
     AND COALESCE(current_setting('atara.allow_inventory_batch_balance_update', true), '')
       <> OLD.id::text THEN
    RAISE EXCEPTION 'inventory_batches.remaining_qty may only change through stock_movements'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.remaining_qty > NEW.initial_qty THEN
    RAISE EXCEPTION 'remaining_qty cannot exceed initial_qty for batch %', OLD.id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION apply_stock_movement() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_remaining numeric(18,6);
  v_warehouse_id uuid;
  v_item_id uuid;
  v_item_type item_type;
  v_original_batch_id uuid;
  v_original_qty numeric(18,6);
BEGIN
  SELECT remaining_qty, warehouse_id, item_id
    INTO v_remaining, v_warehouse_id, v_item_id
    FROM inventory_batches
   WHERE id = NEW.batch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory batch % does not exist', NEW.batch_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.warehouse_id <> v_warehouse_id OR NEW.item_id <> v_item_id THEN
    RAISE EXCEPTION 'Movement warehouse/item does not match batch %', NEW.batch_id
      USING ERRCODE = '23514';
  END IF;

  SELECT item_type INTO v_item_type FROM items WHERE id = NEW.item_id;
  IF v_item_type <> 'STOCKED' THEN
    RAISE EXCEPTION 'Stock movements require a STOCKED item'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.movement_type IN (
    'OPENING_BALANCE', 'PURCHASE_IN', 'SALES_RETURN_IN', 'TRANSFER_IN',
    'REPACK_IN', 'ADJUSTMENT_IN', 'REVERSAL_IN'
  ) THEN
    IF NEW.qty_change <= 0 THEN
      RAISE EXCEPTION 'Movement type % requires a positive quantity', NEW.movement_type
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.movement_type IN (
    'PURCHASE_RETURN_OUT', 'SALES_OUT', 'TRANSFER_OUT', 'REPACK_OUT',
    'REPACK_WASTE', 'ADJUSTMENT_OUT', 'REVERSAL_OUT'
  ) THEN
    IF NEW.qty_change >= 0 THEN
      RAISE EXCEPTION 'Movement type % requires a negative quantity', NEW.movement_type
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported movement type %', NEW.movement_type
      USING ERRCODE = '23514';
  END IF;

  IF NEW.movement_type IN ('REVERSAL_IN', 'REVERSAL_OUT')
     AND NEW.reverses_movement_id IS NULL THEN
    RAISE EXCEPTION 'Reversal movements must reference reverses_movement_id'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.movement_type NOT IN ('REVERSAL_IN', 'REVERSAL_OUT')
     AND NEW.reverses_movement_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only reversal movements may set reverses_movement_id'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.reverses_movement_id IS NOT NULL THEN
    SELECT batch_id, qty_change
      INTO v_original_batch_id, v_original_qty
      FROM stock_movements
     WHERE id = NEW.reverses_movement_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed movement % does not exist', NEW.reverses_movement_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original_batch_id <> NEW.batch_id THEN
      RAISE EXCEPTION 'Reversal must use the same inventory batch as the original movement'
        USING ERRCODE = '23514';
    END IF;

    IF (v_original_qty > 0 AND NEW.qty_change > 0)
       OR (v_original_qty < 0 AND NEW.qty_change < 0) THEN
      RAISE EXCEPTION 'Reversal movement must have the opposite sign of the original movement'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  NEW.balance_after := v_remaining + NEW.qty_change;
  IF NEW.balance_after < 0 THEN
    RAISE EXCEPTION 'Insufficient stock in batch %: available %, requested %',
      NEW.batch_id, v_remaining, NEW.qty_change
      USING ERRCODE = '23514';
  END IF;

  PERFORM set_config(
    'atara.allow_inventory_batch_balance_update',
    NEW.batch_id::text,
    true
  );

  UPDATE inventory_batches
     SET remaining_qty = NEW.balance_after
   WHERE id = NEW.batch_id;

  PERFORM set_config('atara.allow_inventory_batch_balance_update', '', true);

  RETURN NEW;
END;
$$;

CREATE FUNCTION apply_treasury_transaction() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_balance numeric(18,4);
  v_original_account uuid;
  v_original_amount numeric(18,4);
BEGIN
  SELECT current_balance
    INTO v_balance
    FROM financial_accounts
   WHERE id = NEW.account_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial account % does not exist', NEW.account_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.txn_type IN ('CASH_IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN
    IF NEW.amount_signed <= 0 THEN
      RAISE EXCEPTION 'Treasury transaction type % requires a positive amount', NEW.txn_type
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.txn_type IN ('CASH_OUT', 'TRANSFER_OUT', 'ADJUSTMENT_OUT') THEN
    IF NEW.amount_signed >= 0 THEN
      RAISE EXCEPTION 'Treasury transaction type % requires a negative amount', NEW.txn_type
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported treasury transaction type %', NEW.txn_type
      USING ERRCODE = '23514';
  END IF;

  IF NEW.reverses_transaction_id IS NOT NULL THEN
    SELECT account_id, amount_signed
      INTO v_original_account, v_original_amount
      FROM treasury_transactions
     WHERE id = NEW.reverses_transaction_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed treasury transaction % does not exist', NEW.reverses_transaction_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original_account <> NEW.account_id THEN
      RAISE EXCEPTION 'Treasury reversal must use the same financial account'
        USING ERRCODE = '23514';
    END IF;

    IF (v_original_amount > 0 AND NEW.amount_signed > 0)
       OR (v_original_amount < 0 AND NEW.amount_signed < 0) THEN
      RAISE EXCEPTION 'Treasury reversal must have the opposite sign of the original transaction'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  NEW.balance_after := v_balance + NEW.amount_signed;

  UPDATE financial_accounts
     SET current_balance = NEW.balance_after
   WHERE id = NEW.account_id;

  RETURN NEW;
END;
$$;

CREATE FUNCTION enforce_posted_document_immutability() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' THEN
      RAISE EXCEPTION 'Posted % rows cannot be deleted', TG_TABLE_NAME
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status <> 'POSTED' THEN
    RETURN NEW;
  END IF;

  v_old := to_jsonb(OLD) - 'updated_at';
  v_new := to_jsonb(NEW) - 'updated_at';

  IF TG_TABLE_NAME IN ('purchase_invoices', 'sales_invoices') THEN
    v_old := v_old - 'paid_amount';
    v_new := v_new - 'paid_amount';
  END IF;

  IF v_old IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'Posted % rows are immutable except for derived fields', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION reject_posted_line_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status document_status;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'purchase_invoice_items' THEN
      SELECT status INTO v_status
        FROM purchase_invoices
       WHERE id = COALESCE(NEW.purchase_invoice_id, OLD.purchase_invoice_id);
    WHEN 'purchase_return_items' THEN
      SELECT status INTO v_status
        FROM purchase_returns
       WHERE id = COALESCE(NEW.purchase_return_id, OLD.purchase_return_id);
    WHEN 'stock_transfer_items' THEN
      SELECT status INTO v_status
        FROM stock_transfers
       WHERE id = COALESCE(NEW.transfer_id, OLD.transfer_id);
    WHEN 'repack_order_lines' THEN
      SELECT status INTO v_status
        FROM repack_orders
       WHERE id = COALESCE(NEW.repack_order_id, OLD.repack_order_id);
    WHEN 'sales_invoice_items' THEN
      SELECT status INTO v_status
        FROM sales_invoices
       WHERE id = COALESCE(NEW.sales_invoice_id, OLD.sales_invoice_id);
    WHEN 'sales_invoice_item_batches' THEN
      SELECT si.status INTO v_status
        FROM sales_invoice_items sii
        JOIN sales_invoices si ON si.id = sii.sales_invoice_id
       WHERE sii.id = COALESCE(NEW.sales_invoice_item_id, OLD.sales_invoice_item_id);
    WHEN 'sales_return_items' THEN
      SELECT status INTO v_status
        FROM sales_returns
       WHERE id = COALESCE(NEW.sales_return_id, OLD.sales_return_id);
    ELSE
      RAISE EXCEPTION 'Unsupported line table %', TG_TABLE_NAME
        USING ERRCODE = '0A000';
  END CASE;

  IF v_status = 'POSTED' THEN
    RAISE EXCEPTION 'Lines of posted % are immutable', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_document_posting() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'POSTED' OR OLD.status = 'POSTED' THEN
    RETURN NEW;
  END IF;

  CASE TG_TABLE_NAME
    WHEN 'purchase_invoices' THEN
      IF EXISTS (
        SELECT 1
          FROM purchase_invoice_items pii
          JOIN items i ON i.id = pii.item_id
         WHERE pii.purchase_invoice_id = NEW.id
           AND i.item_type = 'STOCKED'
           AND pii.batch_id IS NULL
      ) THEN
        RAISE EXCEPTION 'Posted purchase invoices require a batch for every STOCKED line'
          USING ERRCODE = '23514';
      END IF;
    WHEN 'stock_transfers' THEN
      IF EXISTS (
        SELECT 1
          FROM stock_transfer_items
         WHERE transfer_id = NEW.id
           AND dest_batch_id IS NULL
      ) THEN
        RAISE EXCEPTION 'Posted stock transfers require a destination batch on every line'
          USING ERRCODE = '23514';
      END IF;
    WHEN 'repack_orders' THEN
      IF EXISTS (
        SELECT 1
          FROM repack_order_lines
         WHERE repack_order_id = NEW.id
           AND direction = 'OUTPUT'
           AND batch_id IS NULL
      ) THEN
        RAISE EXCEPTION 'Posted repack orders require a batch on every output line'
          USING ERRCODE = '23514';
      END IF;
    WHEN 'sales_invoices' THEN
      IF EXISTS (
        SELECT 1
          FROM sales_invoice_items sii
         WHERE sii.sales_invoice_id = NEW.id
           AND sii.base_qty <> COALESCE(
             (
               SELECT SUM(sib.deducted_base_qty)
                 FROM sales_invoice_item_batches sib
                WHERE sib.sales_invoice_item_id = sii.id
             ),
             0
           )
      ) THEN
        RAISE EXCEPTION 'Sales invoice line allocations must sum to base_qty before posting'
          USING ERRCODE = '23514';
      END IF;
  END CASE;

  RETURN NEW;
END;
$$;

CREATE FUNCTION prevent_category_cycle() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    WITH RECURSIVE ancestors AS (
      SELECT id, parent_id
        FROM categories
       WHERE id = NEW.parent_id
      UNION ALL
      SELECT c.id, c.parent_id
        FROM categories c
        JOIN ancestors a ON c.id = a.parent_id
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Category % cannot be its own ancestor', NEW.id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_role_permissions() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF array_position(NEW.permissions, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Role permissions cannot contain NULL values'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(NEW.permissions) AS permission
     WHERE btrim(permission) = ''
  ) THEN
    RAISE EXCEPTION 'Role permissions cannot contain empty strings'
      USING ERRCODE = '23514';
  END IF;

  IF cardinality(NEW.permissions) <> (
    SELECT count(DISTINCT permission) FROM unnest(NEW.permissions) AS permission
  ) THEN
    RAISE EXCEPTION 'Role permissions cannot contain duplicate values'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_item_uom() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_base_uom_id uuid;
  v_base_dimension uom_dimension;
  v_dimension uom_dimension;
BEGIN
  SELECT i.base_uom_id, u.dimension
    INTO v_base_uom_id, v_base_dimension
    FROM items i
    JOIN units_of_measure u ON u.id = i.base_uom_id
   WHERE i.id = NEW.item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item % does not exist', NEW.item_id
      USING ERRCODE = '23503';
  END IF;

  SELECT dimension INTO v_dimension
    FROM units_of_measure
   WHERE id = NEW.uom_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unit of measure % does not exist', NEW.uom_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.is_base THEN
    IF NEW.uom_id <> v_base_uom_id THEN
      RAISE EXCEPTION 'Base item UoM row must use items.base_uom_id'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.conversion_factor <> 1 THEN
      RAISE EXCEPTION 'Base item UoM row must have conversion_factor = 1'
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_dimension <> v_base_dimension THEN
    RAISE EXCEPTION 'Alternative UoM dimension % must match base dimension %',
      v_dimension, v_base_dimension
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION ensure_item_base_uom() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_item_id uuid;
  v_base_uom_id uuid;
  v_base_dimension uom_dimension;
BEGIN
  IF TG_TABLE_NAME = 'items' THEN
    v_item_id := NEW.id;
  ELSE
    v_item_id := COALESCE(NEW.item_id, OLD.item_id);
  END IF;

  SELECT i.base_uom_id, u.dimension
    INTO v_base_uom_id, v_base_dimension
    FROM items i
    JOIN units_of_measure u ON u.id = i.base_uom_id
   WHERE i.id = v_item_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM item_uoms iu
     WHERE iu.item_id = v_item_id
       AND iu.is_base
       AND iu.uom_id = v_base_uom_id
       AND iu.conversion_factor = 1
  ) THEN
    RAISE EXCEPTION 'Item % must have exactly one valid base UoM row', v_item_id
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM item_uoms iu
      JOIN units_of_measure u ON u.id = iu.uom_id
     WHERE iu.item_id = v_item_id
       AND NOT iu.is_base
       AND u.dimension <> v_base_dimension
  ) THEN
    RAISE EXCEPTION 'Item % has an alternative UoM with a mismatched dimension', v_item_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE FUNCTION validate_document_line_uom() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'repack_order_lines' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM item_uoms
       WHERE item_id = NEW.item_id
         AND uom_id = NEW.uom_id
    ) THEN
      RAISE EXCEPTION 'Repack line UoM % does not belong to item %', NEW.uom_id, NEW.item_id
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
        FROM item_uoms
       WHERE id = NEW.item_uom_id
         AND item_id = NEW.item_id
    ) THEN
      RAISE EXCEPTION 'Item UoM % does not belong to item %', NEW.item_uom_id, NEW.item_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_purchase_invoice_item() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice_warehouse uuid;
  v_batch_warehouse uuid;
  v_batch_item uuid;
BEGIN
  IF NEW.batch_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT warehouse_id INTO v_invoice_warehouse
    FROM purchase_invoices
   WHERE id = NEW.purchase_invoice_id;

  SELECT warehouse_id, item_id INTO v_batch_warehouse, v_batch_item
    FROM inventory_batches
   WHERE id = NEW.batch_id;

  IF v_batch_warehouse <> v_invoice_warehouse OR v_batch_item <> NEW.item_id THEN
    RAISE EXCEPTION 'Purchase line batch must match invoice warehouse and item'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_sales_invoice_item_batch() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice_warehouse uuid;
  v_item_id uuid;
  v_batch_warehouse uuid;
  v_batch_item uuid;
BEGIN
  SELECT si.warehouse_id, sii.item_id
    INTO v_invoice_warehouse, v_item_id
    FROM sales_invoice_items sii
    JOIN sales_invoices si ON si.id = sii.sales_invoice_id
   WHERE sii.id = NEW.sales_invoice_item_id;

  SELECT warehouse_id, item_id
    INTO v_batch_warehouse, v_batch_item
    FROM inventory_batches
   WHERE id = NEW.batch_id;

  IF v_batch_warehouse <> v_invoice_warehouse OR v_batch_item <> v_item_id THEN
    RAISE EXCEPTION 'Sales allocation batch must match invoice warehouse and item'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_purchase_return_item() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_return_invoice_id uuid;
  v_invoice_warehouse uuid;
  v_original_invoice_id uuid;
  v_original_batch_id uuid;
  v_original_item_id uuid;
  v_batch_warehouse uuid;
  v_batch_item uuid;
BEGIN
  SELECT pr.purchase_invoice_id, pi.warehouse_id
    INTO v_return_invoice_id, v_invoice_warehouse
    FROM purchase_returns pr
    JOIN purchase_invoices pi ON pi.id = pr.purchase_invoice_id
   WHERE pr.id = NEW.purchase_return_id;

  SELECT purchase_invoice_id, batch_id, item_id
    INTO v_original_invoice_id, v_original_batch_id, v_original_item_id
    FROM purchase_invoice_items
   WHERE id = NEW.purchase_invoice_item_id;

  IF v_original_invoice_id <> v_return_invoice_id THEN
    RAISE EXCEPTION 'Purchase return line must reference a line on the same invoice'
      USING ERRCODE = '23514';
  END IF;

  IF v_original_batch_id IS NOT NULL AND v_original_batch_id <> NEW.batch_id THEN
    RAISE EXCEPTION 'Purchase return batch must match the original purchase line batch'
      USING ERRCODE = '23514';
  END IF;

  SELECT warehouse_id, item_id INTO v_batch_warehouse, v_batch_item
    FROM inventory_batches
   WHERE id = NEW.batch_id;

  IF v_batch_warehouse <> v_invoice_warehouse OR v_batch_item <> v_original_item_id THEN
    RAISE EXCEPTION 'Purchase return batch must match the original invoice warehouse and item'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_sales_return_item() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_return_invoice_id uuid;
  v_original_invoice_id uuid;
BEGIN
  SELECT sales_invoice_id INTO v_return_invoice_id
    FROM sales_returns
   WHERE id = NEW.sales_return_id;

  SELECT sii.sales_invoice_id INTO v_original_invoice_id
    FROM sales_invoice_item_batches sib
    JOIN sales_invoice_items sii ON sii.id = sib.sales_invoice_item_id
   WHERE sib.id = NEW.sales_invoice_item_batch_id;

  IF v_original_invoice_id <> v_return_invoice_id THEN
    RAISE EXCEPTION 'Sales return line must reference an allocation on the same invoice'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_stock_transfer_item() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_from_warehouse uuid;
  v_to_warehouse uuid;
  v_source_warehouse uuid;
  v_source_item uuid;
  v_dest_warehouse uuid;
  v_dest_item uuid;
BEGIN
  SELECT from_warehouse_id, to_warehouse_id
    INTO v_from_warehouse, v_to_warehouse
    FROM stock_transfers
   WHERE id = NEW.transfer_id;

  SELECT warehouse_id, item_id
    INTO v_source_warehouse, v_source_item
    FROM inventory_batches
   WHERE id = NEW.source_batch_id;

  IF v_source_warehouse <> v_from_warehouse OR v_source_item <> NEW.item_id THEN
    RAISE EXCEPTION 'Transfer source batch must match source warehouse and item'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.dest_batch_id IS NOT NULL THEN
    SELECT warehouse_id, item_id
      INTO v_dest_warehouse, v_dest_item
      FROM inventory_batches
     WHERE id = NEW.dest_batch_id;

    IF v_dest_warehouse <> v_to_warehouse OR v_dest_item <> NEW.item_id THEN
      RAISE EXCEPTION 'Transfer destination batch must match destination warehouse and item'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_repack_line() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_warehouse_id uuid;
  v_batch_warehouse uuid;
  v_batch_item uuid;
BEGIN
  SELECT warehouse_id INTO v_warehouse_id
    FROM repack_orders
   WHERE id = NEW.repack_order_id;

  IF NEW.batch_id IS NOT NULL THEN
    SELECT warehouse_id, item_id
      INTO v_batch_warehouse, v_batch_item
      FROM inventory_batches
     WHERE id = NEW.batch_id;

    IF v_batch_warehouse <> v_warehouse_id OR v_batch_item <> NEW.item_id THEN
      RAISE EXCEPTION 'Repack batch must match order warehouse and item'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_payment_allocation() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_payment payments%ROWTYPE;
  v_invoice_status document_status;
  v_invoice_party uuid;
  v_total numeric(18,4);
BEGIN
  SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment % does not exist', NEW.payment_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.invoice_type = 'SALES' THEN
    SELECT status, customer_id INTO v_invoice_status, v_invoice_party
      FROM sales_invoices
     WHERE id = NEW.invoice_id;

    IF NOT FOUND OR v_invoice_status <> 'POSTED' THEN
      RAISE EXCEPTION 'Sales payment allocation requires a posted sales invoice'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.direction <> 'IN' THEN
      RAISE EXCEPTION 'Sales invoice allocations require an inbound payment'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.party_id IS NULL AND v_invoice_party IS NOT NULL THEN
      RAISE EXCEPTION 'A party payment is required for a named sales customer'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.party_id IS NOT NULL AND v_invoice_party IS NULL THEN
      RAISE EXCEPTION 'A walk-in sales invoice may only be allocated to a null-party payment'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.party_id IS NOT NULL
       AND v_invoice_party IS NOT NULL
       AND v_payment.party_id <> v_invoice_party THEN
      RAISE EXCEPTION 'Payment party does not match sales invoice customer'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT status, supplier_id INTO v_invoice_status, v_invoice_party
      FROM purchase_invoices
     WHERE id = NEW.invoice_id;

    IF NOT FOUND OR v_invoice_status <> 'POSTED' THEN
      RAISE EXCEPTION 'Purchase payment allocation requires a posted purchase invoice'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.direction <> 'OUT' THEN
      RAISE EXCEPTION 'Purchase invoice allocations require an outbound payment'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.party_id IS NULL
       OR v_invoice_party IS NULL
       OR v_payment.party_id <> v_invoice_party THEN
      RAISE EXCEPTION 'Payment party must match purchase invoice supplier'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT COALESCE(SUM(allocated_amount), 0)
    INTO v_total
    FROM payment_allocations
   WHERE payment_id = NEW.payment_id;

  IF v_total > v_payment.amount THEN
    RAISE EXCEPTION 'Allocated amount % exceeds payment amount %', v_total, v_payment.amount
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE FUNCTION validate_payment_allocations_total() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_total numeric(18,4);
BEGIN
  SELECT COALESCE(SUM(allocated_amount), 0)
    INTO v_total
    FROM payment_allocations
   WHERE payment_id = NEW.id;

  IF v_total > NEW.amount THEN
    RAISE EXCEPTION 'Allocated amount % exceeds payment amount %', v_total, NEW.amount
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE FUNCTION validate_stock_movement_ref() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF NEW.ref_id IS NULL THEN
    IF NEW.ref_type = 'OPENING_BALANCE' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'stock_movements.ref_id is required for ref_type %', NEW.ref_type
      USING ERRCODE = '23514';
  END IF;

  v_ok := CASE NEW.ref_type
    WHEN 'PURCHASE_INVOICE' THEN EXISTS (
      SELECT 1 FROM purchase_invoices WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    WHEN 'PURCHASE_RETURN' THEN EXISTS (
      SELECT 1 FROM purchase_returns WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    WHEN 'SALES_INVOICE' THEN EXISTS (
      SELECT 1 FROM sales_invoices WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    WHEN 'SALES_RETURN' THEN EXISTS (
      SELECT 1 FROM sales_returns WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    WHEN 'STOCK_TRANSFER' THEN EXISTS (
      SELECT 1 FROM stock_transfers WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    WHEN 'REPACK_ORDER' THEN EXISTS (
      SELECT 1 FROM repack_orders WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    ELSE false
  END;

  IF NOT v_ok THEN
    RAISE EXCEPTION 'Invalid or unposted stock movement reference % / %',
      NEW.ref_type, NEW.ref_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE FUNCTION validate_treasury_ref() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF NEW.ref_type = 'OPENING_BALANCE' THEN
    IF NEW.ref_id IS NOT NULL THEN
      RAISE EXCEPTION 'Opening balance transactions must not set ref_id'
        USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.ref_id IS NULL THEN
    RAISE EXCEPTION 'treasury_transactions.ref_id is required for ref_type %', NEW.ref_type
      USING ERRCODE = '23514';
  END IF;

  IF NEW.ref_type IN ('ACCOUNT_TRANSFER', 'MANUAL_ADJUSTMENT') THEN
    RAISE EXCEPTION 'Treasury reference type % is reserved', NEW.ref_type
      USING ERRCODE = '0A000';
  END IF;

  v_ok := CASE NEW.ref_type
    WHEN 'PAYMENT' THEN EXISTS (
      SELECT 1 FROM payments WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    WHEN 'EXPENSE' THEN EXISTS (
      SELECT 1 FROM expenses WHERE id = NEW.ref_id AND status = 'POSTED'
    )
    ELSE false
  END;

  IF NOT v_ok THEN
    RAISE EXCEPTION 'Invalid or unposted treasury reference % / %',
      NEW.ref_type, NEW.ref_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
