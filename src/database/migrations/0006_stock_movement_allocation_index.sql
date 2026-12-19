DROP INDEX IF EXISTS uq_stock_movements_source_line;

CREATE UNIQUE INDEX uq_stock_movements_source_line
  ON stock_movements (ref_type, ref_id, source_line_id, movement_type, batch_id)
  WHERE source_line_id IS NOT NULL;
