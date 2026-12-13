-- Phase 2: reservation operations. Does not alter 001–003 files.
-- Incomplete values stay NULL. 0 is a real amount. Do not coerce unknown to zero.

CREATE SEQUENCE IF NOT EXISTS ops.reservation_public_code_seq;

ALTER TABLE ops.customers
  ADD COLUMN IF NOT EXISTS first_name TEXT,
  ADD COLUMN IF NOT EXISTS last_name TEXT,
  ADD COLUMN IF NOT EXISTS country TEXT;

ALTER TABLE ops.activities
  ADD COLUMN IF NOT EXISTS is_public_catalog BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pricing_kind TEXT,
  ADD COLUMN IF NOT EXISTS default_currency TEXT NOT NULL DEFAULT 'USD';

ALTER TABLE ops.activities DROP CONSTRAINT IF EXISTS activities_pricing_kind_check;
ALTER TABLE ops.activities
  ADD CONSTRAINT activities_pricing_kind_check CHECK (
    pricing_kind IS NULL OR pricing_kind IN ('per_person', 'fixed')
  );
ALTER TABLE ops.activities DROP CONSTRAINT IF EXISTS activities_currency_check;
ALTER TABLE ops.activities
  ADD CONSTRAINT activities_currency_check CHECK (default_currency IN ('USD', 'UYU'));

ALTER TABLE ops.reservations
  ADD COLUMN IF NOT EXISTS assignment_ops_status TEXT NOT NULL DEFAULT 'unassigned',
  ADD COLUMN IF NOT EXISTS collected_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE ops.reservations DROP CONSTRAINT IF EXISTS reservations_booking_status;
ALTER TABLE ops.reservations
  ADD CONSTRAINT reservations_booking_status CHECK (booking_status IN (
    'draft', 'pending_confirmation', 'confirmed', 'completed', 'cancelled', 'no_show'
  ));

ALTER TABLE ops.reservations DROP CONSTRAINT IF EXISTS reservations_assignment_ops_status;
ALTER TABLE ops.reservations
  ADD CONSTRAINT reservations_assignment_ops_status CHECK (assignment_ops_status IN (
    'unassigned', 'pending', 'assigned', 'in_progress', 'completed'
  ));

ALTER TABLE ops.reservations DROP CONSTRAINT IF EXISTS reservations_currency_ops;
ALTER TABLE ops.reservations
  ADD CONSTRAINT reservations_currency_ops CHECK (currency IN ('USD', 'UYU'));

ALTER TABLE ops.reservation_items
  ADD COLUMN IF NOT EXISTS adult_count INTEGER,
  ADD COLUMN IF NOT EXISTS child_count INTEGER,
  ADD COLUMN IF NOT EXISTS tentative_range_start DATE,
  ADD COLUMN IF NOT EXISTS tentative_range_end DATE,
  ADD COLUMN IF NOT EXISTS pickup_point TEXT,
  ADD COLUMN IF NOT EXISTS pricing_kind TEXT,
  ADD COLUMN IF NOT EXISTS unit_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS assignment_ops_status TEXT NOT NULL DEFAULT 'unassigned',
  ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_pricing_kind;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_pricing_kind CHECK (
    pricing_kind IS NULL OR pricing_kind IN ('per_person', 'fixed')
  );
ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_assignment_ops;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_assignment_ops CHECK (assignment_ops_status IN (
    'unassigned', 'pending', 'assigned', 'in_progress', 'completed', 'cancelled'
  ));
ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_adults;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_adults CHECK (adult_count IS NULL OR adult_count >= 0);
ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_children;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_children CHECK (child_count IS NULL OR child_count >= 0);
ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_range;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_range CHECK (
    tentative_range_start IS NULL
    OR tentative_range_end IS NULL
    OR tentative_range_end >= tentative_range_start
  );
ALTER TABLE ops.reservation_items DROP CONSTRAINT IF EXISTS reservation_items_currency_ops;
ALTER TABLE ops.reservation_items
  ADD CONSTRAINT reservation_items_currency_ops CHECK (currency IN ('USD', 'UYU'));

ALTER TABLE ops.departures DROP CONSTRAINT IF EXISTS departures_currency_ops;
ALTER TABLE ops.departures ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE ops.departures DROP CONSTRAINT IF EXISTS departures_currency_ops;
ALTER TABLE ops.departures
  ADD CONSTRAINT departures_currency_ops CHECK (currency IN ('USD', 'UYU'));

ALTER TABLE ops.reservation_events DROP CONSTRAINT IF EXISTS reservation_events_type;
ALTER TABLE ops.reservation_events
  ADD CONSTRAINT reservation_events_type CHECK (event_type IN (
    'created',
    'updated',
    'rescheduled',
    'cancelled',
    'uncancelled',
    'item_added',
    'item_updated',
    'item_cancelled',
    'departure_linked',
    'departure_unlinked',
    'customer_linked',
    'payment_updated',
    'assignment_updated'
  ));

CREATE INDEX IF NOT EXISTS reservations_public_code_idx ON ops.reservations (public_code);
CREATE INDEX IF NOT EXISTS reservations_assignment_idx ON ops.reservations (assignment_ops_status);
CREATE INDEX IF NOT EXISTS reservation_items_assignment_idx ON ops.reservation_items (assignment_ops_status);

COMMENT ON COLUMN ops.reservations.collected_amount IS 'NULL = unknown collected total. 0 = nothing collected.';
COMMENT ON COLUMN ops.reservation_items.unit_amount IS 'NULL = unknown unit price. 0 = complimentary / zero price.';
COMMENT ON COLUMN ops.reservations.row_version IS 'Optimistic concurrency. PATCH must send the current version.';
