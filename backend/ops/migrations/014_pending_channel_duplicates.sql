-- Pending commercial channel: same customer + same external reference must not
-- create two reservations. Different customers may share a reference until the
-- channel is identified. PostgreSQL unique indexes ignore NULL channel_id in
-- reservations_channel_external_uidx, so this partial unique index is required.
-- Does not rewrite existing identified-channel rows.

CREATE UNIQUE INDEX IF NOT EXISTS reservations_pending_external_customer_uidx
  ON ops.reservations (external_code, customer_id)
  WHERE channel_id IS NULL
    AND customer_id IS NOT NULL
    AND external_code IS NOT NULL
    AND btrim(external_code) <> '';

COMMENT ON INDEX ops.reservations_pending_external_customer_uidx IS
  'Prevents concurrent duplicate pending-channel reservations for the same customer and external reference.';
