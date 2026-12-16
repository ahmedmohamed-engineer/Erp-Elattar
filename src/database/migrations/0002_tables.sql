CREATE SEQUENCE purchase_invoice_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE purchase_return_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE sales_invoice_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE sales_return_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE stock_transfer_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE repack_order_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE payment_doc_no_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE expense_doc_no_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(32) NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  name_ar varchar(100) NOT NULL,
  name_en varchar(100),
  permissions text[] NOT NULL DEFAULT '{}'::text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  username varchar(64) NOT NULL CHECK (btrim(username) <> ''),
  password_hash text NOT NULL CHECK (btrim(password_hash) <> ''),
  full_name varchar(200) NOT NULL CHECK (btrim(full_name) <> ''),
  is_active boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES categories (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code varchar(32) NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  name_ar varchar(200) NOT NULL,
  name_en varchar(200),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT categories_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TABLE units_of_measure (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(32) NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  name_ar varchar(100) NOT NULL,
  name_en varchar(100),
  dimension uom_dimension NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(32) NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  name_ar varchar(200) NOT NULL,
  name_en varchar(200),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES categories (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  base_uom_id uuid NOT NULL REFERENCES units_of_measure (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sku varchar(64) NOT NULL UNIQUE CHECK (btrim(sku) <> ''),
  name_ar varchar(200) NOT NULL,
  name_en varchar(200),
  item_type item_type NOT NULL,
  min_stock_alert numeric(18,6) CHECK (min_stock_alert IS NULL OR min_stock_alert >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE item_uoms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  uom_id uuid NOT NULL REFERENCES units_of_measure (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  conversion_factor numeric(20,10) NOT NULL CHECK (conversion_factor > 0),
  barcode varchar(128) CHECK (barcode IS NULL OR btrim(barcode) <> ''),
  retail_price numeric(18,4) CHECK (retail_price IS NULL OR retail_price >= 0),
  wholesale_price numeric(18,4) CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
  is_base boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_item_uoms_item_uom UNIQUE (item_id, uom_id),
  CONSTRAINT item_uoms_base_factor CHECK (NOT is_base OR conversion_factor = 1)
);

CREATE TABLE parties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(32) NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  type party_type NOT NULL,
  name varchar(200) NOT NULL CHECK (btrim(name) <> ''),
  phone varchar(32),
  credit_limit numeric(18,4) CHECK (credit_limit IS NULL OR credit_limit >= 0),
  current_balance numeric(18,4) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE financial_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(32) NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  name_ar varchar(200) NOT NULL,
  type financial_account_type NOT NULL,
  currency char(3) NOT NULL DEFAULT 'EGP' CHECK (currency = 'EGP'),
  current_balance numeric(18,4) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inventory_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_number varchar(128) NOT NULL CHECK (btrim(batch_number) <> ''),
  unit_cost numeric(18,6) NOT NULL CHECK (unit_cost >= 0),
  initial_qty numeric(18,6) NOT NULL CHECK (initial_qty >= 0),
  remaining_qty numeric(18,6) NOT NULL CHECK (remaining_qty >= 0),
  production_date date,
  expiry_date date,
  status batch_status NOT NULL DEFAULT 'ACTIVE',
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_batches_remaining_within_initial CHECK (remaining_qty <= initial_qty),
  CONSTRAINT inventory_batches_dates CHECK (
    expiry_date IS NULL OR production_date IS NULL OR expiry_date >= production_date
  )
);

CREATE TABLE stock_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid NOT NULL REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  movement_type stock_movement_type NOT NULL,
  ref_type stock_ref_type NOT NULL,
  ref_id uuid,
  qty_change numeric(18,6) NOT NULL CHECK (qty_change <> 0),
  cost_snapshot numeric(18,6) NOT NULL CHECK (cost_snapshot >= 0),
  balance_after numeric(18,6) NOT NULL CHECK (balance_after >= 0),
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_line_id uuid,
  reverses_movement_id bigint REFERENCES stock_movements (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'TR-' || lpad(nextval('stock_transfer_doc_no_seq')::text, 6, '0')
  ),
  from_warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  to_warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status document_status NOT NULL DEFAULT 'DRAFT',
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  reverses_transfer_id uuid REFERENCES stock_transfers (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_transfers_different_warehouses CHECK (from_warehouse_id <> to_warehouse_id),
  CONSTRAINT stock_transfers_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL)),
  CONSTRAINT stock_transfers_not_self_reversing CHECK (reverses_transfer_id IS NULL OR reverses_transfer_id <> id)
);

CREATE TABLE stock_transfer_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES stock_transfers (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_batch_id uuid NOT NULL REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  dest_batch_id uuid REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_transfer_items_line_unique UNIQUE (transfer_id, line_no)
);

CREATE TABLE repack_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'RP-' || lpad(nextval('repack_order_doc_no_seq')::text, 6, '0')
  ),
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_type repack_order_type NOT NULL,
  wastage_treatment wastage_treatment NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  reverses_repack_order_id uuid REFERENCES repack_orders (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT repack_orders_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL)),
  CONSTRAINT repack_orders_not_self_reversing CHECK (
    reverses_repack_order_id IS NULL OR reverses_repack_order_id <> id
  )
);

CREATE TABLE repack_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repack_order_id uuid NOT NULL REFERENCES repack_orders (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  direction repack_direction NOT NULL,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  uom_id uuid NOT NULL REFERENCES units_of_measure (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entered_qty numeric(18,6) NOT NULL CHECK (entered_qty > 0),
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  allocated_cost numeric(18,4) CHECK (allocated_cost IS NULL OR allocated_cost >= 0),
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT repack_order_lines_input_batch CHECK (direction <> 'INPUT' OR batch_id IS NOT NULL),
  CONSTRAINT repack_order_lines_line_unique UNIQUE (repack_order_id, line_no)
);

CREATE TABLE purchase_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'PI-' || lpad(nextval('purchase_invoice_doc_no_seq')::text, 6, '0')
  ),
  supplier_id uuid NOT NULL REFERENCES parties (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_date date NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  total_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  paid_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  landed_cost_extra numeric(18,4) NOT NULL DEFAULT 0 CHECK (landed_cost_extra >= 0),
  landed_cost_method landed_cost_method NOT NULL DEFAULT 'NONE',
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_invoices_paid_within_total CHECK (paid_amount <= total_amount),
  CONSTRAINT purchase_invoices_landed_cost CHECK (
    landed_cost_method <> 'NONE' OR landed_cost_extra = 0
  ),
  CONSTRAINT purchase_invoices_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL))
);

CREATE TABLE purchase_invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_invoice_id uuid NOT NULL REFERENCES purchase_invoices (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_uom_id uuid NOT NULL REFERENCES item_uoms (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entered_qty numeric(18,6) NOT NULL CHECK (entered_qty > 0),
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  unit_price numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  allocated_landed_cost numeric(18,4) NOT NULL DEFAULT 0 CHECK (allocated_landed_cost >= 0),
  effective_base_cost numeric(18,6) NOT NULL CHECK (effective_base_cost >= 0),
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_invoice_items_line_unique UNIQUE (purchase_invoice_id, line_no)
);

CREATE TABLE purchase_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'PR-' || lpad(nextval('purchase_return_doc_no_seq')::text, 6, '0')
  ),
  purchase_invoice_id uuid NOT NULL REFERENCES purchase_invoices (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_date date NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  total_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_returns_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL))
);

CREATE TABLE purchase_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_return_id uuid NOT NULL REFERENCES purchase_returns (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  purchase_invoice_item_id uuid NOT NULL REFERENCES purchase_invoice_items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid NOT NULL REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  line_total numeric(18,4) NOT NULL CHECK (line_total >= 0),
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_return_items_line_unique UNIQUE (purchase_return_id, line_no)
);

CREATE TABLE sales_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'SI-' || lpad(nextval('sales_invoice_doc_no_seq')::text, 6, '0')
  ),
  customer_id uuid REFERENCES parties (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sale_channel sale_channel NOT NULL,
  invoice_date date NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  total_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  paid_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  total_cogs numeric(18,4) NOT NULL DEFAULT 0 CHECK (total_cogs >= 0),
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_invoices_paid_within_total CHECK (paid_amount <= total_amount),
  CONSTRAINT sales_invoices_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL))
);

CREATE TABLE sales_invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_invoice_id uuid NOT NULL REFERENCES sales_invoices (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL REFERENCES items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_uom_id uuid NOT NULL REFERENCES item_uoms (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entered_qty numeric(18,6) NOT NULL CHECK (entered_qty > 0),
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  unit_sell_price numeric(18,4) NOT NULL CHECK (unit_sell_price >= 0),
  line_total numeric(18,4) NOT NULL CHECK (line_total >= 0),
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_invoice_items_line_unique UNIQUE (sales_invoice_id, line_no)
);

CREATE TABLE sales_invoice_item_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_invoice_item_id uuid NOT NULL REFERENCES sales_invoice_items (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid NOT NULL REFERENCES inventory_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  deducted_base_qty numeric(18,6) NOT NULL CHECK (deducted_base_qty > 0),
  unit_cost_price numeric(18,6) NOT NULL CHECK (unit_cost_price >= 0),
  line_cogs numeric(18,4) NOT NULL CHECK (line_cogs >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_item_batches_line_batch UNIQUE (sales_invoice_item_id, batch_id)
);

CREATE TABLE sales_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'SR-' || lpad(nextval('sales_return_doc_no_seq')::text, 6, '0')
  ),
  sales_invoice_id uuid NOT NULL REFERENCES sales_invoices (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_date date NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  total_amount numeric(18,4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_returns_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL))
);

CREATE TABLE sales_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_return_id uuid NOT NULL REFERENCES sales_returns (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sales_invoice_item_batch_id uuid NOT NULL REFERENCES sales_invoice_item_batches (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  base_qty numeric(18,6) NOT NULL CHECK (base_qty > 0),
  line_total numeric(18,4) NOT NULL CHECK (line_total >= 0),
  line_no integer NOT NULL CHECK (line_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_return_items_line_unique UNIQUE (sales_return_id, line_no)
);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'PAY-' || lpad(nextval('payment_doc_no_seq')::text, 6, '0')
  ),
  direction payment_direction NOT NULL,
  party_id uuid REFERENCES parties (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id uuid NOT NULL REFERENCES financial_accounts (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  payment_date date NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL))
);

CREATE TABLE payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_type payment_invoice_type NOT NULL,
  invoice_id uuid NOT NULL,
  allocated_amount numeric(18,4) NOT NULL CHECK (allocated_amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_payment_allocations_payment_invoice UNIQUE (payment_id, invoice_type, invoice_id)
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no varchar(32) NOT NULL UNIQUE DEFAULT (
    'EXP-' || lpad(nextval('expense_doc_no_seq')::text, 6, '0')
  ),
  account_id uuid NOT NULL REFERENCES financial_accounts (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  category varchar(100) NOT NULL CHECK (btrim(category) <> ''),
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  expense_date date NOT NULL,
  status document_status NOT NULL DEFAULT 'DRAFT',
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expenses_posted_at CHECK ((status = 'POSTED') = (posted_at IS NOT NULL))
);

CREATE TABLE treasury_transactions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES financial_accounts (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  txn_type treasury_txn_type NOT NULL,
  amount_signed numeric(18,4) NOT NULL CHECK (amount_signed <> 0),
  balance_after numeric(18,4) NOT NULL,
  ref_type treasury_ref_type NOT NULL,
  ref_id uuid,
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_line_id uuid,
  reverses_transaction_id bigint REFERENCES treasury_transactions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid,
  action varchar(64) NOT NULL CHECK (btrim(action) <> ''),
  entity_type varchar(64) NOT NULL CHECK (btrim(entity_type) <> ''),
  entity_id text NOT NULL CHECK (btrim(entity_id) <> ''),
  old_values jsonb,
  new_values jsonb,
  ip_address inet,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope varchar(64) NOT NULL CHECK (btrim(scope) <> ''),
  key varchar(200) NOT NULL CHECK (btrim(key) <> ''),
  request_hash varchar(64) NOT NULL CHECK (btrim(request_hash) <> ''),
  status idempotency_status NOT NULL DEFAULT 'IN_PROGRESS',
  resource_type varchar(64),
  resource_id text,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT uq_idempotency_scope_key UNIQUE (scope, key),
  CONSTRAINT idempotency_keys_completed_at CHECK (status <> 'COMPLETED' OR completed_at IS NOT NULL)
);
