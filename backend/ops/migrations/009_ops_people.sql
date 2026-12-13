-- Phase 4: administrative profiles, experience associations and rate history.
ALTER TABLE ops.guides
  ADD COLUMN first_name TEXT,
  ADD COLUMN last_name TEXT,
  ADD COLUMN email TEXT,
  ADD COLUMN languages TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN usual_availability TEXT,
  ADD CONSTRAINT guides_languages_check CHECK (
    languages <@ ARRAY['es', 'en', 'pt']::text[] AND array_position(languages, NULL::text) IS NULL
  );

ALTER TABLE ops.providers
  ADD COLUMN contact_name TEXT,
  ADD COLUMN email TEXT,
  ADD COLUMN phone TEXT,
  ADD COLUMN website TEXT,
  ADD COLUMN logo_path TEXT,
  ADD COLUMN collaboration TEXT NOT NULL DEFAULT 'service',
  ADD CONSTRAINT providers_collaboration_check CHECK (collaboration IN ('commercial', 'service', 'both'));

CREATE TABLE ops.guide_activities (
  guide_id UUID NOT NULL REFERENCES ops.guides (id),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  PRIMARY KEY (guide_id, activity_id)
);

INSERT INTO ops.guide_activities (guide_id, activity_id)
SELECT DISTINCT guide_id, activity_id FROM ops.guide_capabilities;

UPDATE ops.guides g
SET languages = c.languages
FROM (
  SELECT guide_id, array_agg(DISTINCT language ORDER BY language) AS languages
  FROM ops.guide_capabilities
  GROUP BY guide_id
) c
WHERE c.guide_id = g.id;

CREATE TABLE ops.provider_activities (
  provider_id UUID NOT NULL REFERENCES ops.providers (id),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  PRIMARY KEY (provider_id, activity_id)
);

CREATE INDEX guide_availability_guide_kind_idx ON ops.guide_availability (guide_id, kind);
CREATE INDEX departure_providers_provider_idx ON ops.departure_providers (provider_id);

CREATE TABLE ops.responsible_rate_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guide_id UUID REFERENCES ops.guides (id),
  provider_id UUID REFERENCES ops.providers (id),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  amount NUMERIC(12, 2) NOT NULL,
  currency TEXT NOT NULL,
  unit TEXT NOT NULL,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_to TIMESTAMPTZ,
  CONSTRAINT responsible_rate_owner_unit_check CHECK (
    (guide_id IS NOT NULL AND provider_id IS NULL AND unit IN ('activity', 'passenger', 'hour'))
    OR (provider_id IS NOT NULL AND guide_id IS NULL AND unit IN ('passenger', 'service', 'group'))
  ),
  CONSTRAINT responsible_rate_amount_check CHECK (amount >= 0 AND amount <> 'NaN'::numeric),
  CONSTRAINT responsible_rate_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT responsible_rate_range_check CHECK (valid_to IS NULL OR valid_to > valid_from)
);

CREATE UNIQUE INDEX responsible_rate_current_guide_uidx
  ON ops.responsible_rate_history (guide_id, activity_id)
  WHERE guide_id IS NOT NULL AND valid_to IS NULL;

CREATE UNIQUE INDEX responsible_rate_current_provider_uidx
  ON ops.responsible_rate_history (provider_id, activity_id)
  WHERE provider_id IS NOT NULL AND valid_to IS NULL;

CREATE INDEX responsible_rate_guide_history_idx
  ON ops.responsible_rate_history (guide_id, activity_id, valid_from DESC)
  WHERE guide_id IS NOT NULL;

CREATE INDEX responsible_rate_provider_history_idx
  ON ops.responsible_rate_history (provider_id, activity_id, valid_from DESC)
  WHERE provider_id IS NOT NULL;

-- Store historical snapshots separately from profile and rate edits.
ALTER TABLE ops.reservation_items ADD COLUMN cost_currency TEXT;
ALTER TABLE ops.departure_assignments
  ADD COLUMN fee_amount NUMERIC(12, 2),
  ADD COLUMN fee_currency TEXT;
