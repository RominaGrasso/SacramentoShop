ALTER TABLE ops.providers
  ADD COLUMN address TEXT,
  ADD COLUMN internal_notes TEXT,
  ADD COLUMN logo_bytes BYTEA,
  ADD COLUMN logo_content_type TEXT,
  ADD CONSTRAINT providers_uploaded_logo_check CHECK (
    (logo_bytes IS NULL AND logo_content_type IS NULL) OR
    (logo_path IS NULL AND logo_bytes IS NOT NULL AND octet_length(logo_bytes) BETWEEN 1 AND 524288
     AND logo_content_type IS NOT NULL AND logo_content_type IN ('image/png', 'image/jpeg'))
  );

-- A provider may participate in its own right, independently of being a reservation's primary provider.
-- Keep the existing relation (and its cost) even when its use as primary ends.
ALTER TABLE ops.departure_providers ADD COLUMN is_complementary BOOLEAN NOT NULL DEFAULT true;

-- The reservation editor writes this audit event when it creates a primary-only link.
-- Do not infer this from a matching item alone: migration 010 also linked older departures.
UPDATE ops.departure_providers dp
SET is_complementary = false
WHERE EXISTS (
  SELECT 1 FROM ops.reservation_events e
  WHERE e.event_type = 'assignment_updated' AND e.payload->>'mode' = 'provider'
    AND e.payload->>'providerId' = dp.provider_id::text AND e.payload->>'departureId' = dp.departure_id::text
)
AND NOT EXISTS (
  SELECT 1 FROM ops.reservation_events e
  WHERE e.event_type = 'departure_linked' AND e.payload->>'departureId' = dp.departure_id::text
);

CREATE INDEX reservation_items_responsible_provider_idx ON ops.reservation_items (responsible_provider_id)
  WHERE responsible_provider_id IS NOT NULL;
