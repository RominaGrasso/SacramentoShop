-- Keep the initial catalog identity independent of edits to either name or logo.
ALTER TABLE ops.providers ADD COLUMN IF NOT EXISTS partner_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS providers_partner_key_uidx
  ON ops.providers (partner_key) WHERE partner_key IS NOT NULL;

-- A departure can have multiple providers. Store the selected one per item,
-- while continuing to resolve older reservations through their departure.
ALTER TABLE ops.reservation_items
  ADD COLUMN IF NOT EXISTS responsible_provider_id UUID REFERENCES ops.providers(id);

UPDATE ops.reservation_items i
SET responsible_provider_id = (
  SELECT dp.provider_id FROM ops.departure_providers dp
  WHERE dp.departure_id = i.departure_id ORDER BY dp.id LIMIT 1
)
WHERE i.responsible_provider_id IS NULL AND i.responsible_kind <> 'none'
  AND EXISTS (SELECT 1 FROM ops.departure_providers dp WHERE dp.departure_id = i.departure_id);
