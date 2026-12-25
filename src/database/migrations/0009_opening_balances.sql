CREATE TYPE opening_party_direction AS ENUM ('RECEIVABLE', 'PAYABLE');

CREATE SEQUENCE opening_balance_doc_no_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE opening_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'OB-' || lpad(nextval('opening_balance_doc_no_seq')::text, 6, '0')
  ),
  effective_date date NOT NULL DEFAULT current_date,
  status document_status NOT NULL DEFAULT 'POSTED',
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz NOT NULL DEFAULT now(),
  notes text,
  reverses_opening_balance_id uuid
    REFERENCES opening_balances (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opening_balances_posted_only CHECK (status = 'POSTED'),
  CONSTRAINT opening_balances_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL)),
  CONSTRAINT opening_balances_not_self_reversing CHECK (
    reverses_opening_balance_id IS NULL OR reverses_opening_balance_id <> id
  )
);

CREATE UNIQUE INDEX uq_opening_balances_reversal
  ON opening_balances (reverses_opening_balance_id)
  WHERE reverses_opening_balance_id IS NOT NULL;

CREATE TABLE opening_balance_stock_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opening_balance_id uuid NOT NULL
    REFERENCES opening_balances (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid NOT NULL REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  uom_id uuid NOT NULL REFERENCES units_of_measure (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entered_qty numeric(18,6) NOT NULL CHECK (entered_qty > 0),
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  unit_cost numeric(18,6) NOT NULL CHECK (unit_cost >= 0),
  movement_id bigint NOT NULL UNIQUE
    REFERENCES stock_movements (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reverses_line_id uuid REFERENCES opening_balance_stock_lines (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opening_balance_stock_lines_line_unique UNIQUE (opening_balance_id, line_no),
  CONSTRAINT opening_balance_stock_lines_not_self_reversing CHECK (
    reverses_line_id IS NULL OR reverses_line_id <> id
  )
);

CREATE UNIQUE INDEX uq_opening_balance_stock_lines_reversal
  ON opening_balance_stock_lines (reverses_line_id)
  WHERE reverses_line_id IS NOT NULL;

CREATE TABLE opening_balance_party_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opening_balance_id uuid NOT NULL
    REFERENCES opening_balances (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  party_id uuid NOT NULL REFERENCES parties (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  direction opening_party_direction NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  reverses_line_id uuid REFERENCES opening_balance_party_lines (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opening_balance_party_lines_line_unique UNIQUE (opening_balance_id, line_no),
  CONSTRAINT opening_balance_party_lines_not_self_reversing CHECK (
    reverses_line_id IS NULL OR reverses_line_id <> id
  )
);

CREATE UNIQUE INDEX uq_opening_balance_party_lines_reversal
  ON opening_balance_party_lines (reverses_line_id)
  WHERE reverses_line_id IS NOT NULL;

CREATE TABLE opening_balance_treasury_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opening_balance_id uuid NOT NULL
    REFERENCES opening_balances (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL CHECK (line_no > 0),
  account_id uuid NOT NULL
    REFERENCES financial_accounts (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  direction payment_direction NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  transaction_id bigint NOT NULL UNIQUE
    REFERENCES treasury_transactions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reverses_line_id uuid REFERENCES opening_balance_treasury_lines (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opening_balance_treasury_lines_line_unique UNIQUE (opening_balance_id, line_no),
  CONSTRAINT opening_balance_treasury_lines_not_self_reversing CHECK (
    reverses_line_id IS NULL OR reverses_line_id <> id
  )
);

CREATE UNIQUE INDEX uq_opening_balance_treasury_lines_reversal
  ON opening_balance_treasury_lines (reverses_line_id)
  WHERE reverses_line_id IS NOT NULL;

CREATE FUNCTION validate_opening_balance_reversal_document() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_original opening_balances%ROWTYPE;
BEGIN
  IF NEW.reverses_opening_balance_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_original
    FROM opening_balances
   WHERE id = NEW.reverses_opening_balance_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reversed opening balance % does not exist',
      NEW.reverses_opening_balance_id
      USING ERRCODE = '23503';
  END IF;

  IF v_original.status <> 'POSTED' THEN
    RAISE EXCEPTION 'Opening balance reversals require a POSTED original document'
      USING ERRCODE = '23514';
  END IF;

  IF v_original.reverses_opening_balance_id IS NOT NULL THEN
    RAISE EXCEPTION 'An opening balance reversal cannot itself be reversed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_opening_balance_stock_line() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_doc opening_balances%ROWTYPE;
  v_original opening_balance_stock_lines%ROWTYPE;
  v_ok boolean;
BEGIN
  SELECT * INTO v_doc FROM opening_balances WHERE id = NEW.opening_balance_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opening balance % does not exist', NEW.opening_balance_id
      USING ERRCODE = '23503';
  END IF;

  IF v_doc.status <> 'POSTED' THEN
    RAISE EXCEPTION 'Opening balance stock lines require a POSTED document'
      USING ERRCODE = '23514';
  END IF;

  IF v_doc.reverses_opening_balance_id IS NULL THEN
    IF NEW.reverses_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'Original opening balance lines must not reference reverses_line_id'
        USING ERRCODE = '23514';
    END IF;

    v_ok := EXISTS (
      SELECT 1
        FROM stock_movements m
        JOIN inventory_batches b ON b.id = m.batch_id
       WHERE m.id = NEW.movement_id
         AND m.movement_type = 'OPENING_BALANCE'
         AND m.ref_type = 'OPENING_BALANCE'
         AND m.ref_id = NEW.opening_balance_id
         AND m.source_line_id = NEW.id
         AND m.batch_id = NEW.batch_id
         AND m.warehouse_id = NEW.warehouse_id
         AND m.item_id = NEW.item_id
         AND m.qty_change = NEW.base_qty
         AND m.cost_snapshot = NEW.unit_cost
         AND b.warehouse_id = NEW.warehouse_id
         AND b.item_id = NEW.item_id
    );
  ELSE
    IF NEW.reverses_line_id IS NULL THEN
      RAISE EXCEPTION 'Opening balance reversal lines must reference reverses_line_id'
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_original
      FROM opening_balance_stock_lines
     WHERE id = NEW.reverses_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed opening balance stock line % does not exist',
        NEW.reverses_line_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original.opening_balance_id <> v_doc.reverses_opening_balance_id THEN
      RAISE EXCEPTION 'Opening balance stock reversal must mirror a line from the reversed document'
        USING ERRCODE = '23514';
    END IF;

    IF v_original.reverses_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'An opening balance stock line reversal cannot itself be reversed'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.warehouse_id <> v_original.warehouse_id
       OR NEW.item_id <> v_original.item_id
       OR NEW.batch_id <> v_original.batch_id
       OR NEW.uom_id <> v_original.uom_id
       OR NEW.entered_qty <> v_original.entered_qty
       OR NEW.base_qty <> v_original.base_qty
       OR NEW.unit_cost <> v_original.unit_cost THEN
      RAISE EXCEPTION 'Opening balance stock reversal line must mirror the original quantities and cost'
        USING ERRCODE = '23514';
    END IF;

    v_ok := EXISTS (
      SELECT 1
        FROM stock_movements m
        JOIN stock_movements original_m ON original_m.id = m.reverses_movement_id
       WHERE m.id = NEW.movement_id
         AND m.movement_type = 'REVERSAL_OUT'
         AND m.ref_type = 'OPENING_BALANCE'
         AND m.ref_id = NEW.opening_balance_id
         AND m.source_line_id = NEW.id
         AND m.batch_id = NEW.batch_id
         AND m.warehouse_id = NEW.warehouse_id
         AND m.item_id = NEW.item_id
         AND m.qty_change = -NEW.base_qty
         AND m.cost_snapshot = NEW.unit_cost
         AND original_m.id = v_original.movement_id
         AND original_m.movement_type = 'OPENING_BALANCE'
         AND original_m.ref_type = 'OPENING_BALANCE'
         AND original_m.ref_id = v_original.opening_balance_id
         AND original_m.source_line_id = v_original.id
    );
  END IF;

  IF NOT v_ok THEN
    RAISE EXCEPTION 'Opening balance stock line does not match its stock movement'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_opening_balance_party_line() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_doc opening_balances%ROWTYPE;
  v_original opening_balance_party_lines%ROWTYPE;
  v_party_type party_type;
BEGIN
  SELECT * INTO v_doc FROM opening_balances WHERE id = NEW.opening_balance_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opening balance % does not exist', NEW.opening_balance_id
      USING ERRCODE = '23503';
  END IF;

  IF v_doc.status <> 'POSTED' THEN
    RAISE EXCEPTION 'Opening balance party lines require a POSTED document'
      USING ERRCODE = '23514';
  END IF;

  IF v_doc.reverses_opening_balance_id IS NULL THEN
    IF NEW.reverses_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'Original opening balance lines must not reference reverses_line_id'
        USING ERRCODE = '23514';
    END IF;

    SELECT type INTO v_party_type FROM parties WHERE id = NEW.party_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Party % does not exist', NEW.party_id
        USING ERRCODE = '23503';
    END IF;

    IF (NEW.direction = 'RECEIVABLE' AND v_party_type NOT IN ('CUSTOMER', 'BOTH'))
       OR (NEW.direction = 'PAYABLE' AND v_party_type NOT IN ('SUPPLIER', 'BOTH')) THEN
      RAISE EXCEPTION 'Party type % cannot carry a % opening balance',
        v_party_type, NEW.direction
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.reverses_line_id IS NULL THEN
      RAISE EXCEPTION 'Opening balance reversal lines must reference reverses_line_id'
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_original
      FROM opening_balance_party_lines
     WHERE id = NEW.reverses_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed opening balance party line % does not exist',
        NEW.reverses_line_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original.opening_balance_id <> v_doc.reverses_opening_balance_id THEN
      RAISE EXCEPTION 'Opening balance party reversal must mirror a line from the reversed document'
        USING ERRCODE = '23514';
    END IF;

    IF v_original.reverses_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'An opening balance party line reversal cannot itself be reversed'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.party_id <> v_original.party_id
       OR NEW.amount <> v_original.amount
       OR NEW.direction = v_original.direction THEN
      RAISE EXCEPTION 'Opening balance party reversal must mirror the original party and amount with the opposite direction'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_opening_balance_treasury_line() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_doc opening_balances%ROWTYPE;
  v_original opening_balance_treasury_lines%ROWTYPE;
  v_transaction treasury_transactions%ROWTYPE;
  v_expected_type treasury_txn_type;
  v_expected_signed numeric(18,4);
BEGIN
  SELECT * INTO v_doc FROM opening_balances WHERE id = NEW.opening_balance_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opening balance % does not exist', NEW.opening_balance_id
      USING ERRCODE = '23503';
  END IF;

  IF v_doc.status <> 'POSTED' THEN
    RAISE EXCEPTION 'Opening balance treasury lines require a POSTED document'
      USING ERRCODE = '23514';
  END IF;

  v_expected_type := CASE NEW.direction
    WHEN 'IN' THEN 'CASH_IN'::treasury_txn_type
    ELSE 'CASH_OUT'::treasury_txn_type
  END;
  v_expected_signed := CASE NEW.direction
    WHEN 'IN' THEN NEW.amount
    ELSE -NEW.amount
  END;

  SELECT * INTO v_transaction
    FROM treasury_transactions
   WHERE id = NEW.transaction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Treasury transaction % does not exist', NEW.transaction_id
      USING ERRCODE = '23503';
  END IF;

  IF v_doc.reverses_opening_balance_id IS NULL THEN
    IF NEW.reverses_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'Original opening balance lines must not reference reverses_line_id'
        USING ERRCODE = '23514';
    END IF;

    IF v_transaction.txn_type <> v_expected_type
       OR v_transaction.ref_type <> 'OPENING_BALANCE'
       OR v_transaction.ref_id IS DISTINCT FROM NEW.opening_balance_id
       OR v_transaction.account_id <> NEW.account_id
       OR v_transaction.source_line_id IS DISTINCT FROM NEW.id
       OR v_transaction.amount_signed <> v_expected_signed
       OR v_transaction.reverses_transaction_id IS NOT NULL THEN
      RAISE EXCEPTION 'Opening balance treasury line does not match its treasury transaction'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.reverses_line_id IS NULL THEN
      RAISE EXCEPTION 'Opening balance reversal lines must reference reverses_line_id'
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_original
      FROM opening_balance_treasury_lines
     WHERE id = NEW.reverses_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reversed opening balance treasury line % does not exist',
        NEW.reverses_line_id
        USING ERRCODE = '23503';
    END IF;

    IF v_original.opening_balance_id <> v_doc.reverses_opening_balance_id THEN
      RAISE EXCEPTION 'Opening balance treasury reversal must mirror a line from the reversed document'
        USING ERRCODE = '23514';
    END IF;

    IF v_original.reverses_line_id IS NOT NULL THEN
      RAISE EXCEPTION 'An opening balance treasury line reversal cannot itself be reversed'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.account_id <> v_original.account_id
       OR NEW.amount <> v_original.amount
       OR NEW.direction = v_original.direction THEN
      RAISE EXCEPTION 'Opening balance treasury reversal must mirror the original account and amount with the opposite direction'
        USING ERRCODE = '23514';
    END IF;

    IF v_transaction.txn_type <> v_expected_type
       OR v_transaction.ref_type <> 'OPENING_BALANCE'
       OR v_transaction.ref_id IS DISTINCT FROM NEW.opening_balance_id
       OR v_transaction.account_id <> NEW.account_id
       OR v_transaction.source_line_id IS DISTINCT FROM NEW.id
       OR v_transaction.amount_signed <> v_expected_signed
       OR v_transaction.reverses_transaction_id IS DISTINCT FROM v_original.transaction_id THEN
      RAISE EXCEPTION 'Opening balance treasury reversal line does not match its treasury transaction'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_opening_balance_document() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_original opening_balances%ROWTYPE;
BEGIN
  IF NEW.reverses_opening_balance_id IS NULL THEN
    IF (
      (SELECT count(*) FROM opening_balance_stock_lines WHERE opening_balance_id = NEW.id)
      + (SELECT count(*) FROM opening_balance_party_lines WHERE opening_balance_id = NEW.id)
      + (SELECT count(*) FROM opening_balance_treasury_lines WHERE opening_balance_id = NEW.id)
    ) = 0 THEN
      RAISE EXCEPTION 'Opening balance % must contain at least one line', NEW.id
        USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO v_original
    FROM opening_balances
   WHERE id = NEW.reverses_opening_balance_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reversed opening balance % does not exist',
      NEW.reverses_opening_balance_id
      USING ERRCODE = '23503';
  END IF;

  IF (SELECT count(*) FROM opening_balance_stock_lines WHERE opening_balance_id = NEW.id)
       <> (SELECT count(*) FROM opening_balance_stock_lines WHERE opening_balance_id = v_original.id)
     OR EXISTS (
       SELECT 1
         FROM opening_balance_stock_lines original_line
        WHERE original_line.opening_balance_id = v_original.id
          AND NOT EXISTS (
            SELECT 1
              FROM opening_balance_stock_lines reversal_line
             WHERE reversal_line.opening_balance_id = NEW.id
               AND reversal_line.reverses_line_id = original_line.id
          )
     ) THEN
    RAISE EXCEPTION 'Opening balance reversal must mirror every original stock line'
      USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM opening_balance_party_lines WHERE opening_balance_id = NEW.id)
       <> (SELECT count(*) FROM opening_balance_party_lines WHERE opening_balance_id = v_original.id)
     OR EXISTS (
       SELECT 1
         FROM opening_balance_party_lines original_line
        WHERE original_line.opening_balance_id = v_original.id
          AND NOT EXISTS (
            SELECT 1
              FROM opening_balance_party_lines reversal_line
             WHERE reversal_line.opening_balance_id = NEW.id
               AND reversal_line.reverses_line_id = original_line.id
          )
     ) THEN
    RAISE EXCEPTION 'Opening balance reversal must mirror every original party line'
      USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM opening_balance_treasury_lines WHERE opening_balance_id = NEW.id)
       <> (SELECT count(*) FROM opening_balance_treasury_lines WHERE opening_balance_id = v_original.id)
     OR EXISTS (
       SELECT 1
         FROM opening_balance_treasury_lines original_line
        WHERE original_line.opening_balance_id = v_original.id
          AND NOT EXISTS (
            SELECT 1
              FROM opening_balance_treasury_lines reversal_line
             WHERE reversal_line.opening_balance_id = NEW.id
               AND reversal_line.reverses_line_id = original_line.id
          )
     ) THEN
    RAISE EXCEPTION 'Opening balance reversal must mirror every original treasury line'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_opening_balances_updated_at
BEFORE UPDATE ON opening_balances
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_opening_balances_posted_immutable
BEFORE UPDATE OR DELETE ON opening_balances
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_opening_balances_reversal_validate
BEFORE INSERT OR UPDATE ON opening_balances
FOR EACH ROW EXECUTE FUNCTION validate_opening_balance_reversal_document();

CREATE CONSTRAINT TRIGGER trg_opening_balances_complete
AFTER INSERT ON opening_balances
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_opening_balance_document();

CREATE TRIGGER trg_opening_balance_stock_lines_append_only
BEFORE UPDATE OR DELETE ON opening_balance_stock_lines
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE TRIGGER trg_opening_balance_stock_lines_validate
BEFORE INSERT ON opening_balance_stock_lines
FOR EACH ROW EXECUTE FUNCTION validate_opening_balance_stock_line();

CREATE TRIGGER trg_opening_balance_party_lines_append_only
BEFORE UPDATE OR DELETE ON opening_balance_party_lines
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE TRIGGER trg_opening_balance_party_lines_validate
BEFORE INSERT ON opening_balance_party_lines
FOR EACH ROW EXECUTE FUNCTION validate_opening_balance_party_line();

CREATE TRIGGER trg_opening_balance_treasury_lines_append_only
BEFORE UPDATE OR DELETE ON opening_balance_treasury_lines
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE TRIGGER trg_opening_balance_treasury_lines_validate
BEFORE INSERT ON opening_balance_treasury_lines
FOR EACH ROW EXECUTE FUNCTION validate_opening_balance_treasury_line();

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
      RETURN NULL;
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
