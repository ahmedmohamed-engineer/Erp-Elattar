CREATE OR REPLACE FUNCTION validate_document_posting() RETURNS trigger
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
          JOIN items i ON i.id = sii.item_id
         WHERE sii.sales_invoice_id = NEW.id
           AND i.item_type = 'STOCKED'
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
