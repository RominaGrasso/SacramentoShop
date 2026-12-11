-- Allow operational status changes to be recorded in reservation history.
-- Idempotent. Does not alter 001–007 files.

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
    'assignment_updated',
    'ops_status_changed'
  ));
