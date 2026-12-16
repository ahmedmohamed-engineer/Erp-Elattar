CREATE TRIGGER trg_roles_updated_at
BEFORE UPDATE ON roles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_roles_permissions
BEFORE INSERT OR UPDATE ON roles
FOR EACH ROW EXECUTE FUNCTION validate_role_permissions();

CREATE TRIGGER trg_users_updated_at
BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_categories_updated_at
BEFORE UPDATE ON categories
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_categories_cycle
BEFORE INSERT OR UPDATE ON categories
FOR EACH ROW EXECUTE FUNCTION prevent_category_cycle();

CREATE TRIGGER trg_units_of_measure_updated_at
BEFORE UPDATE ON units_of_measure
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_warehouses_updated_at
BEFORE UPDATE ON warehouses
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_items_updated_at
BEFORE UPDATE ON items
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE CONSTRAINT TRIGGER trg_items_base_uom
AFTER INSERT OR UPDATE ON items
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION ensure_item_base_uom();

CREATE TRIGGER trg_item_uoms_updated_at
BEFORE UPDATE ON item_uoms
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_item_uoms_validate
BEFORE INSERT OR UPDATE ON item_uoms
FOR EACH ROW EXECUTE FUNCTION validate_item_uom();

CREATE CONSTRAINT TRIGGER trg_item_uoms_base_uom
AFTER INSERT OR UPDATE OR DELETE ON item_uoms
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION ensure_item_base_uom();

CREATE TRIGGER trg_parties_updated_at
BEFORE UPDATE ON parties
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_financial_accounts_updated_at
BEFORE UPDATE ON financial_accounts
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_inventory_batches_guard
BEFORE UPDATE OR DELETE ON inventory_batches
FOR EACH ROW EXECUTE FUNCTION guard_inventory_batch_update();

CREATE TRIGGER trg_inventory_batches_updated_at
BEFORE UPDATE ON inventory_batches
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_stock_movements_apply
BEFORE INSERT ON stock_movements
FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

CREATE TRIGGER trg_stock_movements_append_only
BEFORE UPDATE OR DELETE ON stock_movements
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE CONSTRAINT TRIGGER trg_stock_movements_ref
AFTER INSERT ON stock_movements
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_stock_movement_ref();

CREATE TRIGGER trg_stock_transfers_updated_at
BEFORE UPDATE ON stock_transfers
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_stock_transfers_posted_immutable
BEFORE UPDATE OR DELETE ON stock_transfers
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_stock_transfers_posting_validation
BEFORE UPDATE ON stock_transfers
FOR EACH ROW EXECUTE FUNCTION validate_document_posting();

CREATE TRIGGER trg_stock_transfer_items_updated_at
BEFORE UPDATE ON stock_transfer_items
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_stock_transfer_items_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON stock_transfer_items
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_stock_transfer_items_validate
BEFORE INSERT OR UPDATE ON stock_transfer_items
FOR EACH ROW EXECUTE FUNCTION validate_stock_transfer_item();

CREATE TRIGGER trg_repack_orders_updated_at
BEFORE UPDATE ON repack_orders
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_repack_orders_posted_immutable
BEFORE UPDATE OR DELETE ON repack_orders
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_repack_orders_posting_validation
BEFORE UPDATE ON repack_orders
FOR EACH ROW EXECUTE FUNCTION validate_document_posting();

CREATE TRIGGER trg_repack_order_lines_updated_at
BEFORE UPDATE ON repack_order_lines
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_repack_order_lines_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON repack_order_lines
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_repack_order_lines_uom
BEFORE INSERT OR UPDATE ON repack_order_lines
FOR EACH ROW EXECUTE FUNCTION validate_document_line_uom();

CREATE TRIGGER trg_repack_order_lines_validate
BEFORE INSERT OR UPDATE ON repack_order_lines
FOR EACH ROW EXECUTE FUNCTION validate_repack_line();

CREATE TRIGGER trg_purchase_invoices_updated_at
BEFORE UPDATE ON purchase_invoices
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_purchase_invoices_posted_immutable
BEFORE UPDATE OR DELETE ON purchase_invoices
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_purchase_invoices_posting_validation
BEFORE UPDATE ON purchase_invoices
FOR EACH ROW EXECUTE FUNCTION validate_document_posting();

CREATE TRIGGER trg_purchase_invoice_items_updated_at
BEFORE UPDATE ON purchase_invoice_items
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_purchase_invoice_items_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON purchase_invoice_items
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_purchase_invoice_items_uom
BEFORE INSERT OR UPDATE ON purchase_invoice_items
FOR EACH ROW EXECUTE FUNCTION validate_document_line_uom();

CREATE TRIGGER trg_purchase_invoice_items_validate
BEFORE INSERT OR UPDATE ON purchase_invoice_items
FOR EACH ROW EXECUTE FUNCTION validate_purchase_invoice_item();

CREATE TRIGGER trg_purchase_returns_updated_at
BEFORE UPDATE ON purchase_returns
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_purchase_returns_posted_immutable
BEFORE UPDATE OR DELETE ON purchase_returns
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_purchase_return_items_updated_at
BEFORE UPDATE ON purchase_return_items
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_purchase_return_items_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON purchase_return_items
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_purchase_return_items_validate
BEFORE INSERT OR UPDATE ON purchase_return_items
FOR EACH ROW EXECUTE FUNCTION validate_purchase_return_item();

CREATE TRIGGER trg_sales_invoices_updated_at
BEFORE UPDATE ON sales_invoices
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_sales_invoices_posted_immutable
BEFORE UPDATE OR DELETE ON sales_invoices
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_sales_invoices_posting_validation
BEFORE UPDATE ON sales_invoices
FOR EACH ROW EXECUTE FUNCTION validate_document_posting();

CREATE TRIGGER trg_sales_invoice_items_updated_at
BEFORE UPDATE ON sales_invoice_items
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_sales_invoice_items_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice_items
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_sales_invoice_items_uom
BEFORE INSERT OR UPDATE ON sales_invoice_items
FOR EACH ROW EXECUTE FUNCTION validate_document_line_uom();

CREATE TRIGGER trg_sales_invoice_item_batches_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice_item_batches
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_sales_invoice_item_batches_validate
BEFORE INSERT OR UPDATE ON sales_invoice_item_batches
FOR EACH ROW EXECUTE FUNCTION validate_sales_invoice_item_batch();

CREATE TRIGGER trg_sales_returns_updated_at
BEFORE UPDATE ON sales_returns
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_sales_returns_posted_immutable
BEFORE UPDATE OR DELETE ON sales_returns
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_sales_return_items_updated_at
BEFORE UPDATE ON sales_return_items
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_sales_return_items_posted_immutable
BEFORE INSERT OR UPDATE OR DELETE ON sales_return_items
FOR EACH ROW EXECUTE FUNCTION reject_posted_line_mutation();

CREATE TRIGGER trg_sales_return_items_validate
BEFORE INSERT OR UPDATE ON sales_return_items
FOR EACH ROW EXECUTE FUNCTION validate_sales_return_item();

CREATE TRIGGER trg_payments_updated_at
BEFORE UPDATE ON payments
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_payments_posted_immutable
BEFORE UPDATE OR DELETE ON payments
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE CONSTRAINT TRIGGER trg_payments_allocations_total
AFTER INSERT OR UPDATE ON payments
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_payment_allocations_total();

CREATE CONSTRAINT TRIGGER trg_payment_allocations_validate
AFTER INSERT OR UPDATE ON payment_allocations
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_payment_allocation();

CREATE TRIGGER trg_expenses_updated_at
BEFORE UPDATE ON expenses
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_expenses_posted_immutable
BEFORE UPDATE OR DELETE ON expenses
FOR EACH ROW EXECUTE FUNCTION enforce_posted_document_immutability();

CREATE TRIGGER trg_treasury_transactions_apply
BEFORE INSERT ON treasury_transactions
FOR EACH ROW EXECUTE FUNCTION apply_treasury_transaction();

CREATE TRIGGER trg_treasury_transactions_append_only
BEFORE UPDATE OR DELETE ON treasury_transactions
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE CONSTRAINT TRIGGER trg_treasury_transactions_ref
AFTER INSERT ON treasury_transactions
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_treasury_ref();

CREATE TRIGGER trg_audit_logs_append_only
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();
