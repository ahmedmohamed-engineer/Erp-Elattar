DO $$
DECLARE
  v_null_stock_movements bigint;
  v_null_treasury_transactions bigint;
BEGIN
  SELECT count(*)
    INTO v_null_stock_movements
    FROM stock_movements
   WHERE ref_type = 'OPENING_BALANCE'
     AND ref_id IS NULL;

  IF v_null_stock_movements > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce opening-balance reference integrity: % legacy stock movement(s) have ref_id IS NULL',
      v_null_stock_movements
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)
    INTO v_null_treasury_transactions
    FROM treasury_transactions
   WHERE ref_type = 'OPENING_BALANCE'
     AND ref_id IS NULL;

  IF v_null_treasury_transactions > 0 THEN
    RAISE EXCEPTION
      'Cannot enforce opening-balance reference integrity: % legacy treasury transaction(s) have ref_id IS NULL',
      v_null_treasury_transactions
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION validate_stock_movement_ref() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF NEW.ref_id IS NULL THEN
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
      NEW.source_line_id IS NULL
      AND CASE
        WHEN NEW.movement_type IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT') THEN EXISTS (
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
        WHEN NEW.movement_type IN ('REVERSAL_IN', 'REVERSAL_OUT')
          AND NEW.reverses_movement_id IS NOT NULL THEN EXISTS (
          SELECT 1
            FROM stock_movements original_m
            JOIN audit_logs a
              ON a.entity_type = 'stock_adjustment'
             AND a.entity_id = original_m.ref_id::text
             AND a.action = 'STOCK_ADJUSTMENT'
           WHERE original_m.id = NEW.reverses_movement_id
             AND original_m.ref_type = 'STOCK_ADJUSTMENT'
             AND original_m.ref_id = NEW.ref_id
             AND original_m.movement_type IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT')
             AND original_m.source_line_id IS NULL
             AND original_m.batch_id = NEW.batch_id
             AND original_m.item_id = NEW.item_id
             AND original_m.warehouse_id = NEW.warehouse_id
             AND original_m.cost_snapshot = NEW.cost_snapshot
             AND NEW.qty_change = -original_m.qty_change
             AND (
               (original_m.movement_type = 'ADJUSTMENT_IN' AND NEW.movement_type = 'REVERSAL_OUT')
               OR (original_m.movement_type = 'ADJUSTMENT_OUT' AND NEW.movement_type = 'REVERSAL_IN')
             )
             AND a.user_id = original_m.created_by
             AND a.new_values IS NOT NULL
             AND a.new_values->>'batchId' = original_m.batch_id::text
             AND a.new_values->>'itemId' = original_m.item_id::text
             AND a.new_values->>'warehouseId' = original_m.warehouse_id::text
             AND a.new_values->>'movementType' = original_m.movement_type::text
             AND btrim(COALESCE(a.new_values->>'reason', '')) <> ''
             AND CASE
                   WHEN (a.new_values->>'qtyChange') ~ '^-?[0-9]+(\.[0-9]+)?$'
                   THEN (a.new_values->>'qtyChange')::numeric = original_m.qty_change
                   ELSE false
                 END
        )
        ELSE false
      END
    )
    WHEN 'OPENING_BALANCE' THEN (
      EXISTS (
        SELECT 1 FROM opening_balances WHERE id = NEW.ref_id AND status = 'POSTED'
      )
      AND CASE
        WHEN NEW.movement_type = 'OPENING_BALANCE' THEN EXISTS (
          SELECT 1
            FROM opening_balance_stock_lines l
           WHERE l.opening_balance_id = NEW.ref_id
             AND l.id = NEW.source_line_id
             AND l.movement_id = NEW.id
             AND l.batch_id = NEW.batch_id
             AND l.warehouse_id = NEW.warehouse_id
             AND l.item_id = NEW.item_id
             AND l.base_qty = NEW.qty_change
             AND l.unit_cost = NEW.cost_snapshot
             AND l.reverses_line_id IS NULL
        )
        WHEN NEW.movement_type IN ('REVERSAL_IN', 'REVERSAL_OUT') THEN EXISTS (
          SELECT 1
            FROM opening_balance_stock_lines l
            JOIN opening_balance_stock_lines original_line
              ON original_line.id = l.reverses_line_id
            JOIN stock_movements original_m
              ON original_m.id = NEW.reverses_movement_id
           WHERE l.opening_balance_id = NEW.ref_id
             AND l.id = NEW.source_line_id
             AND l.movement_id = NEW.id
             AND l.batch_id = NEW.batch_id
             AND l.warehouse_id = NEW.warehouse_id
             AND l.item_id = NEW.item_id
             AND l.base_qty = abs(NEW.qty_change)
             AND l.unit_cost = NEW.cost_snapshot
             AND l.reverses_line_id IS NOT NULL
             AND original_line.opening_balance_id = original_m.ref_id
             AND original_m.id = original_line.movement_id
             AND original_m.movement_type = 'OPENING_BALANCE'
             AND original_m.ref_type = 'OPENING_BALANCE'
             AND original_m.source_line_id = original_line.id
        )
        ELSE false
      END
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

CREATE OR REPLACE FUNCTION validate_treasury_ref() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF NEW.ref_type = 'OPENING_BALANCE' THEN
    IF NEW.ref_id IS NULL THEN
      RAISE EXCEPTION 'treasury_transactions.ref_id is required for ref_type %', NEW.ref_type
        USING ERRCODE = '23514';
    END IF;

    v_ok := (
      NEW.txn_type IN ('CASH_IN', 'CASH_OUT')
      AND NEW.source_line_id IS NOT NULL
      AND CASE
        WHEN NEW.reverses_transaction_id IS NULL THEN EXISTS (
          SELECT 1
            FROM opening_balance_treasury_lines l
            JOIN opening_balances ob ON ob.id = l.opening_balance_id
           WHERE ob.id = NEW.ref_id
             AND ob.status = 'POSTED'
             AND l.id = NEW.source_line_id
             AND l.transaction_id = NEW.id
             AND l.account_id = NEW.account_id
             AND l.amount = abs(NEW.amount_signed)
             AND l.direction = CASE
               WHEN NEW.txn_type = 'CASH_IN' THEN 'IN'::payment_direction
               ELSE 'OUT'::payment_direction
             END
             AND l.reverses_line_id IS NULL
        )
        ELSE EXISTS (
          SELECT 1
            FROM opening_balance_treasury_lines l
            JOIN opening_balance_treasury_lines original_line
              ON original_line.id = l.reverses_line_id
            JOIN opening_balances ob ON ob.id = l.opening_balance_id
            JOIN treasury_transactions original_t
              ON original_t.id = NEW.reverses_transaction_id
           WHERE ob.id = NEW.ref_id
             AND ob.status = 'POSTED'
             AND l.id = NEW.source_line_id
             AND l.transaction_id = NEW.id
             AND l.account_id = NEW.account_id
             AND l.amount = abs(NEW.amount_signed)
             AND l.direction = CASE
               WHEN NEW.txn_type = 'CASH_IN' THEN 'IN'::payment_direction
               ELSE 'OUT'::payment_direction
             END
             AND l.reverses_line_id IS NOT NULL
             AND ob.reverses_opening_balance_id = original_line.opening_balance_id
             AND original_t.id = original_line.transaction_id
             AND original_t.ref_type = 'OPENING_BALANCE'
             AND original_t.ref_id = original_line.opening_balance_id
             AND original_t.source_line_id = original_line.id
             AND original_t.account_id = NEW.account_id
             AND original_t.amount_signed = -NEW.amount_signed
             AND original_t.reverses_transaction_id IS NULL
        )
      END
    );

    IF NOT v_ok THEN
      RAISE EXCEPTION 'Invalid or unposted treasury opening balance reference % / %',
        NEW.ref_type, NEW.ref_id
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
