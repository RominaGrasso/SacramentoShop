-- Phase 2 ops: start location, manual guide collection, item ops status, activity notices.
-- Idempotent. Does not alter 001–006 files or public-web catalog.

ALTER TABLE ops.reservation_items
  ADD COLUMN IF NOT EXISTS start_location_kind TEXT,
  ADD COLUMN IF NOT EXISTS ops_status TEXT,
  ADD COLUMN IF NOT EXISTS responsible_kind TEXT;

ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_start_kind;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_start_kind CHECK (
    start_location_kind IS NULL OR start_location_kind IN ('pickup', 'meeting', 'unset')
  );

ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_responsible_kind;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_responsible_kind CHECK (
    responsible_kind IS NULL OR responsible_kind IN ('guide', 'provider', 'pending', 'none')
  );

ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_ops_status;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_ops_status CHECK (
    ops_status IS NULL OR ops_status IN (
      'pending_confirmation', 'confirmed', 'completed', 'no_show', 'cancelled', 'pending_review'
    )
  );

UPDATE ops.reservation_items
SET start_location_kind = CASE
  WHEN start_location_kind IS NOT NULL THEN start_location_kind
  WHEN pickup_point IS NOT NULL AND btrim(pickup_point) <> '' THEN 'pickup'
  WHEN meeting_point IS NOT NULL AND btrim(meeting_point) <> '' THEN 'meeting'
  ELSE 'unset'
END
WHERE start_location_kind IS NULL;

UPDATE ops.reservation_items i
SET ops_status = CASE
  WHEN i.cancelled_at IS NOT NULL THEN 'cancelled'
  WHEN r.booking_status = 'completed' THEN 'completed'
  WHEN r.booking_status = 'no_show' THEN 'no_show'
  WHEN r.booking_status = 'confirmed' THEN 'confirmed'
  WHEN r.booking_status = 'cancelled' THEN 'cancelled'
  ELSE 'pending_confirmation'
END
FROM ops.reservations r
WHERE r.id = i.reservation_id AND i.ops_status IS NULL;

ALTER TABLE ops.reservations
  ADD COLUMN IF NOT EXISTS passenger_cash_currency TEXT;

ALTER TABLE ops.reservations DROP CONSTRAINT IF EXISTS reservations_passenger_cash_currency;
ALTER TABLE ops.reservations
  ADD CONSTRAINT reservations_passenger_cash_currency CHECK (
    passenger_cash_currency IS NULL OR passenger_cash_currency IN ('USD', 'UYU')
  );

CREATE TABLE IF NOT EXISTS ops.activity_ops_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  message TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS activity_ops_notices_activity_active_uidx
  ON ops.activity_ops_notices (activity_id)
  WHERE is_active = true;

COMMENT ON COLUMN ops.reservation_items.start_location_kind IS
  'Active start: pickup, meeting (Plaza de Armas), or unset. Historical pickup/meeting text is retained.';
COMMENT ON COLUMN ops.reservations.passenger_cash_due IS
  'Manual amount Administration tells the assigned collector to charge the passenger. Not auto-filled from sale.';
COMMENT ON COLUMN ops.reservation_items.ops_status IS
  'Per-experience operational status for agenda. Independent of payment status.';
