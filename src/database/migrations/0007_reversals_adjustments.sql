ALTER TABLE payments
  ADD COLUMN reverses_payment_id uuid
    REFERENCES payments (id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE payments
  ADD CONSTRAINT payments_not_self_reversing
  CHECK (reverses_payment_id IS NULL OR reverses_payment_id <> id);

CREATE UNIQUE INDEX uq_payments_reversal
  ON payments (reverses_payment_id)
  WHERE reverses_payment_id IS NOT NULL;

ALTER TABLE expenses
  ADD COLUMN reverses_expense_id uuid
    REFERENCES expenses (id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE expenses
  ADD CONSTRAINT expenses_not_self_reversing
  CHECK (reverses_expense_id IS NULL OR reverses_expense_id <> id);

CREATE UNIQUE INDEX uq_expenses_reversal
  ON expenses (reverses_expense_id)
  WHERE reverses_expense_id IS NOT NULL;

ALTER TABLE payment_allocations
  ADD COLUMN reverses_allocation_id uuid
    REFERENCES payment_allocations (id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE payment_allocations
  ADD CONSTRAINT payment_allocations_not_self_reversing
  CHECK (reverses_allocation_id IS NULL OR reverses_allocation_id <> id);

CREATE UNIQUE INDEX uq_payment_allocations_reversal
  ON payment_allocations (reverses_allocation_id)
  WHERE reverses_allocation_id IS NOT NULL;

ALTER TABLE inventory_batches
  DROP CONSTRAINT inventory_batches_remaining_within_initial;

CREATE OR REPLACE FUNCTION guard_inventory_batch_update() RETURNS trigger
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

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_payment_reversal_document() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_original payments%ROWTYPE;
BEGIN
  IF NEW.reverses_payment_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_original FROM payments WHERE id = NEW.reverses_payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reversed payment % does not exist', NEW.reverses_payment_id
      USING ERRCODE = '23503';
  END IF;

  IF v_original.status <> 'POSTED' THEN
    RAISE EXCEPTION 'Payment reversals require a POSTED original payment'
      USING ERRCODE = '23514';
  END IF;

  IF v_original.reverses_payment_id IS NOT NULL THEN
    RAISE EXCEPTION 'A payment reversal cannot itself be reversed'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.account_id <> v_original.account_id
     OR NEW.party_id IS DISTINCT FROM v_original.party_id
     OR NEW.amount <> v_original.amount THEN
    RAISE EXCEPTION 'Payment reversal must match the original account, party, and amount'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.direction = v_original.direction THEN
    RAISE EXCEPTION 'Payment reversal must use the opposite direction'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payments_reversal_validate
BEFORE INSERT OR UPDATE ON payments
FOR EACH ROW EXECUTE FUNCTION validate_payment_reversal_document();

CREATE FUNCTION validate_expense_reversal_document() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_original expenses%ROWTYPE;
BEGIN
  IF NEW.reverses_expense_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_original FROM expenses WHERE id = NEW.reverses_expense_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reversed expense % does not exist', NEW.reverses_expense_id
      USING ERRCODE = '23503';
  END IF;

  IF v_original.status <> 'POSTED' THEN
    RAISE EXCEPTION 'Expense reversals require a POSTED original expense'
      USING ERRCODE = '23514';
  END IF;

  IF v_original.reverses_expense_id IS NOT NULL THEN
    RAISE EXCEPTION 'An expense reversal cannot itself be reversed'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.account_id <> v_original.account_id OR NEW.amount <> v_original.amount THEN
    RAISE EXCEPTION 'Expense reversal must match the original account and amount'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_expenses_reversal_validate
BEFORE INSERT OR UPDATE ON expenses
FOR EACH ROW EXECUTE FUNCTION validate_expense_reversal_document();

CREATE OR REPLACE FUNCTION validate_payment_allocation() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_payment payments%ROWTYPE;
  v_original payment_allocations%ROWTYPE;
  v_effective_direction payment_direction;
  v_invoice_status document_status;
  v_invoice_party uuid;
  v_total numeric(18,4);
BEGIN
  SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment % does not exist', NEW.payment_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.reverses_allocation_id IS NOT NULL THEN
    SELECT * INTO v_original
      FROM payment_allocations
     WHERE id = NEW.reverses_allocation_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed payment allocation % does not exist', NEW.reverses_allocation_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original.reverses_allocation_id IS NOT NULL THEN
      RAISE EXCEPTION 'A payment allocation reversal cannot itself be reversed'
        USING ERRCODE = '23514';
    END IF;

    IF v_payment.reverses_payment_id IS NULL
       OR v_payment.reverses_payment_id <> v_original.payment_id THEN
      RAISE EXCEPTION 'Reversal allocations must be paid by the reversal of the original payment'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.invoice_type <> v_original.invoice_type
       OR NEW.invoice_id <> v_original.invoice_id
       OR NEW.allocated_amount <> v_original.allocated_amount THEN
      RAISE EXCEPTION 'Reversal allocations must mirror the original invoice and amount'
        USING ERRCODE = '23514';
    END IF;

    v_effective_direction := CASE
      WHEN v_payment.direction = 'IN' THEN 'OUT'::payment_direction
      ELSE 'IN'::payment_direction
    END;
  ELSE
    IF v_payment.reverses_payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'Reversal payments require mirrored payment allocations'
        USING ERRCODE = '23514';
    END IF;
    v_effective_direction := v_payment.direction;
  END IF;

  IF NEW.invoice_type = 'SALES' THEN
    SELECT status, customer_id INTO v_invoice_status, v_invoice_party
      FROM sales_invoices
     WHERE id = NEW.invoice_id;

    IF NOT FOUND OR v_invoice_status <> 'POSTED' THEN
      RAISE EXCEPTION 'Sales payment allocation requires a posted sales invoice'
        USING ERRCODE = '23514';
    END IF;

    IF v_effective_direction <> 'IN' THEN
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

    IF v_effective_direction <> 'OUT' THEN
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

CREATE FUNCTION guard_payment_allocation_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status document_status;
BEGIN
  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_allocations is append-only; % is not permitted', TG_OP
      USING ERRCODE = '55000';
  END IF;

  SELECT status INTO v_status FROM payments WHERE id = NEW.payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment % does not exist', NEW.payment_id
      USING ERRCODE = '23503';
  END IF;

  IF v_status = 'POSTED' THEN
    RAISE EXCEPTION 'Allocations cannot be added to a POSTED payment'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payment_allocations_append_only
BEFORE INSERT OR UPDATE OR DELETE ON payment_allocations
FOR EACH ROW EXECUTE FUNCTION guard_payment_allocation_mutation();

CREATE OR REPLACE FUNCTION apply_stock_movement() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_remaining numeric(18,6);
  v_warehouse_id uuid;
  v_item_id uuid;
  v_item_type item_type;
  v_original_batch_id uuid;
  v_original_qty numeric(18,6);
  v_original_movement_type stock_movement_type;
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
    SELECT batch_id, qty_change, movement_type
      INTO v_original_batch_id, v_original_qty, v_original_movement_type
      FROM stock_movements
     WHERE id = NEW.reverses_movement_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed movement % does not exist', NEW.reverses_movement_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original_movement_type IN ('REVERSAL_IN', 'REVERSAL_OUT') THEN
      RAISE EXCEPTION 'A reversal movement cannot itself be reversed'
        USING ERRCODE = '23514';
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

    IF NEW.qty_change <> -v_original_qty THEN
      RAISE EXCEPTION 'Reversal movement quantity must exactly negate the original movement'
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

CREATE OR REPLACE FUNCTION validate_stock_movement_ref() RETURNS trigger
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
    WHEN 'STOCK_ADJUSTMENT' THEN (
      NEW.movement_type IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT')
      AND NEW.source_line_id IS NULL
      AND EXISTS (
        SELECT 1
          FROM audit_logs a
         WHERE a.entity_type = 'stock_adjustment'
           AND a.entity_id = NEW.ref_id::text
           AND a.action = 'STOCK_ADJUSTMENT'
           AND a.user_id = NEW.created_by
           AND a.new_values IS NOT NULL
           AND a.new_values->>'batchId' = NEW.batch_id::text
           AND a.new_values->>'itemId' = NEW.item_id::text
           AND a.new_values->>'warehouseId' = NEW.warehouse_id::text
           AND a.new_values->>'movementType' = NEW.movement_type::text
           AND btrim(COALESCE(a.new_values->>'reason', '')) <> ''
           AND CASE
                 WHEN (a.new_values->>'qtyChange') ~ '^-?[0-9]+(\.[0-9]+)?$'
                 THEN (a.new_values->>'qtyChange')::numeric = NEW.qty_change
                 ELSE false
               END
      )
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
