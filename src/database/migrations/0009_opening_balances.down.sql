DROP FUNCTION validate_opening_balance_document();
DROP FUNCTION validate_opening_balance_treasury_line();
DROP FUNCTION validate_opening_balance_party_line();
DROP FUNCTION validate_opening_balance_stock_line();
DROP FUNCTION validate_opening_balance_reversal_document();

DROP TABLE opening_balance_treasury_lines;
DROP TABLE opening_balance_party_lines;
DROP TABLE opening_balance_stock_lines;
DROP TABLE opening_balances;

DROP TYPE opening_party_direction;
DROP SEQUENCE opening_balance_doc_no_seq;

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

CREATE OR REPLACE FUNCTION validate_treasury_ref() RETURNS trigger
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
