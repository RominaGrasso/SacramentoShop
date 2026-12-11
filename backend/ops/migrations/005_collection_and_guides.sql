-- Phase 2 UAT: collection fields and date/time split. Does not alter 001–004 files.

ALTER TABLE ops.reservations
  ADD COLUMN IF NOT EXISTS cash_to_guide TEXT,
  ADD COLUMN IF NOT EXISTS collection_notes TEXT,
  ADD COLUMN IF NOT EXISTS collection_guide_id UUID REFERENCES ops.guides (id),
  ADD COLUMN IF NOT EXISTS passenger_cash_due NUMERIC(12, 2);

ALTER TABLE ops.reservations DROP CONSTRAINT IF EXISTS reservations_cash_to_guide;
ALTER TABLE ops.reservations
  ADD CONSTRAINT reservations_cash_to_guide CHECK (
    cash_to_guide IS NULL OR cash_to_guide IN ('yes', 'no', 'undecided')
  );

ALTER TABLE ops.reservation_items
  ADD COLUMN IF NOT EXISTS requested_date DATE,
  ADD COLUMN IF NOT EXISTS requested_time TIME;

ALTER TABLE ops.departures
  ADD COLUMN IF NOT EXISTS requires_guide BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN ops.reservations.cash_to_guide IS 'Passenger cash to guide: yes / no / undecided. Independent of Plexo/Handy.';
COMMENT ON COLUMN ops.reservations.passenger_cash_due IS 'Exact amount the assigned collector should charge the passenger. NULL unknown. Not a guide fee.';
COMMENT ON COLUMN ops.reservations.collected_amount IS 'Amount already collected from the passenger. NULL unknown. 0 means nothing collected.';
