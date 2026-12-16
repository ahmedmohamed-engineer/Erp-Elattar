CREATE INDEX idx_categories_parent ON categories (parent_id);
CREATE INDEX idx_categories_active ON categories (is_active) WHERE is_active;

CREATE INDEX idx_units_of_measure_active ON units_of_measure (is_active) WHERE is_active;

CREATE INDEX idx_warehouses_active ON warehouses (is_active) WHERE is_active;

CREATE INDEX idx_items_category ON items (category_id);
CREATE INDEX idx_items_base_uom ON items (base_uom_id);
CREATE INDEX idx_items_active ON items (is_active) WHERE is_active;

CREATE UNIQUE INDEX uq_item_uoms_one_base ON item_uoms (item_id) WHERE is_base;
CREATE UNIQUE INDEX uq_item_uoms_barcode ON item_uoms (barcode) WHERE barcode IS NOT NULL;
CREATE INDEX idx_item_uoms_uom ON item_uoms (uom_id);

CREATE INDEX idx_parties_type ON parties (type);
CREATE INDEX idx_parties_phone ON parties (phone);
CREATE INDEX idx_parties_active ON parties (is_active) WHERE is_active;

CREATE INDEX idx_financial_accounts_type_active ON financial_accounts (type, is_active);

CREATE INDEX idx_inventory_batches_fefo
  ON inventory_batches (
    warehouse_id,
    item_id,
    expiry_date ASC NULLS LAST,
    received_at ASC,
    id ASC
  )
  INCLUDE (remaining_qty, unit_cost)
  WHERE remaining_qty > 0 AND status = 'ACTIVE';
CREATE INDEX idx_inventory_batches_item_lot ON inventory_batches (item_id, batch_number);
CREATE INDEX idx_inventory_batches_warehouse_item_status
  ON inventory_batches (warehouse_id, item_id, status);

CREATE INDEX idx_stock_movements_batch_time ON stock_movements (batch_id, created_at DESC);
CREATE INDEX idx_stock_movements_item_warehouse_time
  ON stock_movements (item_id, warehouse_id, created_at DESC);
CREATE INDEX idx_stock_movements_ref ON stock_movements (ref_type, ref_id);
CREATE UNIQUE INDEX uq_stock_movements_source_line
  ON stock_movements (ref_type, ref_id, source_line_id, movement_type)
  WHERE source_line_id IS NOT NULL;
CREATE UNIQUE INDEX uq_stock_movements_reversal
  ON stock_movements (reverses_movement_id)
  WHERE reverses_movement_id IS NOT NULL;

CREATE INDEX idx_stock_transfers_status_time ON stock_transfers (status, created_at);
CREATE INDEX idx_stock_transfers_from_warehouse ON stock_transfers (from_warehouse_id);
CREATE INDEX idx_stock_transfers_to_warehouse ON stock_transfers (to_warehouse_id);
CREATE UNIQUE INDEX uq_stock_transfers_reversal
  ON stock_transfers (reverses_transfer_id)
  WHERE reverses_transfer_id IS NOT NULL;

CREATE INDEX idx_stock_transfer_items_transfer ON stock_transfer_items (transfer_id);
CREATE INDEX idx_stock_transfer_items_item ON stock_transfer_items (item_id);
CREATE INDEX idx_stock_transfer_items_source_batch ON stock_transfer_items (source_batch_id);
CREATE INDEX idx_stock_transfer_items_dest_batch ON stock_transfer_items (dest_batch_id);

CREATE INDEX idx_repack_orders_status_time ON repack_orders (status, created_at);
CREATE INDEX idx_repack_orders_warehouse ON repack_orders (warehouse_id);
CREATE UNIQUE INDEX uq_repack_orders_reversal
  ON repack_orders (reverses_repack_order_id)
  WHERE reverses_repack_order_id IS NOT NULL;

CREATE INDEX idx_repack_order_lines_order ON repack_order_lines (repack_order_id);
CREATE INDEX idx_repack_order_lines_item ON repack_order_lines (item_id);
CREATE INDEX idx_repack_order_lines_batch ON repack_order_lines (batch_id);

CREATE INDEX idx_purchase_invoices_supplier_date ON purchase_invoices (supplier_id, invoice_date);
CREATE INDEX idx_purchase_invoices_warehouse_date ON purchase_invoices (warehouse_id, invoice_date);
CREATE INDEX idx_purchase_invoices_status_date ON purchase_invoices (status, invoice_date);

CREATE INDEX idx_purchase_invoice_items_invoice ON purchase_invoice_items (purchase_invoice_id);
CREATE INDEX idx_purchase_invoice_items_item ON purchase_invoice_items (item_id);
CREATE INDEX idx_purchase_invoice_items_batch ON purchase_invoice_items (batch_id);

CREATE INDEX idx_purchase_returns_invoice ON purchase_returns (purchase_invoice_id);
CREATE INDEX idx_purchase_returns_status_date ON purchase_returns (status, return_date);

CREATE INDEX idx_purchase_return_items_return ON purchase_return_items (purchase_return_id);
CREATE INDEX idx_purchase_return_items_invoice_item
  ON purchase_return_items (purchase_invoice_item_id);
CREATE INDEX idx_purchase_return_items_batch ON purchase_return_items (batch_id);

CREATE INDEX idx_sales_invoices_customer_date ON sales_invoices (customer_id, invoice_date);
CREATE INDEX idx_sales_invoices_warehouse_date ON sales_invoices (warehouse_id, invoice_date);
CREATE INDEX idx_sales_invoices_status_date ON sales_invoices (status, invoice_date);

CREATE INDEX idx_sales_invoice_items_invoice ON sales_invoice_items (sales_invoice_id);
CREATE INDEX idx_sales_invoice_items_item ON sales_invoice_items (item_id);

CREATE INDEX idx_sales_invoice_item_batches_batch ON sales_invoice_item_batches (batch_id);

CREATE INDEX idx_sales_returns_invoice ON sales_returns (sales_invoice_id);
CREATE INDEX idx_sales_returns_status_date ON sales_returns (status, return_date);

CREATE INDEX idx_sales_return_items_return ON sales_return_items (sales_return_id);
CREATE INDEX idx_sales_return_items_item_batch ON sales_return_items (sales_invoice_item_batch_id);

CREATE INDEX idx_payments_party_date ON payments (party_id, payment_date);
CREATE INDEX idx_payments_account_date ON payments (account_id, payment_date);
CREATE INDEX idx_payments_status_date ON payments (status, payment_date);

CREATE INDEX idx_payment_allocations_invoice ON payment_allocations (invoice_type, invoice_id);
CREATE INDEX idx_payment_allocations_payment ON payment_allocations (payment_id);

CREATE INDEX idx_expenses_account_date ON expenses (account_id, expense_date);
CREATE INDEX idx_expenses_status_date ON expenses (status, expense_date);

CREATE INDEX idx_treasury_account_time ON treasury_transactions (account_id, created_at DESC);
CREATE INDEX idx_treasury_ref ON treasury_transactions (ref_type, ref_id);
CREATE UNIQUE INDEX uq_treasury_reversal
  ON treasury_transactions (reverses_transaction_id)
  WHERE reverses_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX uq_treasury_ref_no_line
  ON treasury_transactions (ref_type, ref_id, txn_type)
  WHERE source_line_id IS NULL AND ref_id IS NOT NULL;
CREATE UNIQUE INDEX uq_treasury_source_line
  ON treasury_transactions (ref_type, ref_id, source_line_id, txn_type)
  WHERE source_line_id IS NOT NULL;

CREATE UNIQUE INDEX uq_users_username_lower ON users (lower(username));
CREATE INDEX idx_users_role ON users (role_id);
CREATE INDEX idx_users_active ON users (is_active) WHERE is_active;

CREATE INDEX idx_audit_entity_time ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_user_time ON audit_logs (user_id, created_at DESC);
CREATE INDEX idx_audit_action_time ON audit_logs (action, created_at DESC);

CREATE INDEX idx_idempotency_status_time ON idempotency_keys (status, created_at);
