-- Preserve original imported CSV/text fields on committed reservations.
-- Incomplete commercial values stay NULL. Do not coerce unknown amounts to 0.

ALTER TABLE ops.reservation_items
  ADD COLUMN IF NOT EXISTS import_original JSONB;

ALTER TABLE ops.reservations
  ADD COLUMN IF NOT EXISTS import_original JSONB;

CREATE INDEX IF NOT EXISTS reservation_items_import_original_idx
  ON ops.reservation_items ((import_original IS NOT NULL))
  WHERE import_original IS NOT NULL;
