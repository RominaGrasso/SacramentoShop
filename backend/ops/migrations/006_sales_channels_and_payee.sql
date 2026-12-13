-- Phase 2 UI simplification: extra sales channels and collection payee.
-- Idempotent. Does not drop historical agency/email/other rows or reservation data.

ALTER TABLE ops.channels DROP CONSTRAINT IF EXISTS channels_code_check;
ALTER TABLE ops.channels
  ADD CONSTRAINT channels_code_check CHECK (code IN (
    'web', 'getyourguide', 'buquebus', 'agency', 'whatsapp', 'email', 'other', 'viator', 'civitatis'
  ));

INSERT INTO ops.channels (code, name, is_active) VALUES
  ('viator', 'Viator', true),
  ('civitatis', 'Civitatis', true)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  is_active = true;

UPDATE ops.channels SET name = 'Web propia', is_active = true WHERE code = 'web';
UPDATE ops.channels SET is_active = true WHERE code IN ('getyourguide', 'buquebus', 'whatsapp');
UPDATE ops.channels SET is_active = false WHERE code IN ('agency', 'email', 'other');

ALTER TABLE ops.reservations
  ADD COLUMN IF NOT EXISTS collection_payee TEXT;

ALTER TABLE ops.reservations DROP CONSTRAINT IF EXISTS reservations_collection_payee;
ALTER TABLE ops.reservations
  ADD CONSTRAINT reservations_collection_payee CHECK (
    collection_payee IS NULL OR collection_payee IN ('guide', 'provider', 'sacramento', 'undecided')
  );

UPDATE ops.reservations
SET collection_payee = CASE
  WHEN cash_to_guide = 'yes' THEN 'guide'
  WHEN cash_to_guide = 'no' THEN 'sacramento'
  ELSE 'undecided'
END
WHERE collection_payee IS NULL;

COMMENT ON COLUMN ops.reservations.collection_payee IS
  'Who collects from the passenger: guide, provider, sacramento, undecided. Independent of Plexo/Handy.';
