-- ops schema — phase 0 foundation
-- Timezone of record: timestamptz (UTC). Application displays America/Montevideo.
-- Incomplete commercial data stays NULL. Do not invent customers, pax, or datetimes.
-- Cancellations are status changes, never DELETE of reservations/items/departures.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE ops.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  disabled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lower UNIQUE (email),
  CONSTRAINT users_role_check CHECK (role IN ('admin', 'operations', 'finance', 'guide')),
  CONSTRAINT users_email_format CHECK (email = lower(btrim(email)) AND position('@' IN email) > 1)
);

CREATE TABLE ops.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES ops.users (id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user_id_idx ON ops.sessions (user_id);
CREATE INDEX sessions_expires_idx ON ops.sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE ops.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES ops.users (id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ops.channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT channels_code_check CHECK (code IN (
    'web', 'getyourguide', 'buquebus', 'agency', 'whatsapp', 'email', 'other'
  ))
);

CREATE TABLE ops.activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT,
  operation_kind TEXT NOT NULL DEFAULT 'regular',
  default_duration_minutes INTEGER,
  default_capacity INTEGER,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT activities_kind_check CHECK (operation_kind IN ('regular', 'private', 'provider_managed')),
  CONSTRAINT activities_duration_check CHECK (default_duration_minutes IS NULL OR default_duration_minutes > 0),
  CONSTRAINT activities_capacity_check CHECK (default_capacity IS NULL OR default_capacity > 0)
);

-- Catalog list prices over time. Booked amounts live on reservation_items / departures, never rewritten from this table.
CREATE TABLE ops.activity_rate_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  currency TEXT NOT NULL DEFAULT 'USD',
  sale_amount NUMERIC(12, 2),
  cost_amount NUMERIC(12, 2),
  valid_from TIMESTAMPTZ NOT NULL,
  valid_to TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT activity_rate_range CHECK (valid_to IS NULL OR valid_to > valid_from)
);

CREATE INDEX activity_rate_history_activity_idx ON ops.activity_rate_history (activity_id, valid_from);

CREATE TABLE ops.guides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE REFERENCES ops.users (id),
  display_name TEXT NOT NULL,
  phone TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ops.providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE REFERENCES ops.users (id),
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ops.guide_capabilities (
  guide_id UUID NOT NULL REFERENCES ops.guides (id),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  language TEXT NOT NULL,
  PRIMARY KEY (guide_id, activity_id, language),
  CONSTRAINT guide_capabilities_lang CHECK (language IN ('en', 'es', 'pt'))
);

CREATE TABLE ops.guide_availability (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guide_id UUID NOT NULL REFERENCES ops.guides (id),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  kind TEXT NOT NULL,
  notes TEXT,
  CONSTRAINT guide_availability_kind CHECK (kind IN ('available', 'blocked')),
  CONSTRAINT guide_availability_range CHECK (ends_at > starts_at)
);

CREATE TABLE ops.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identification_status TEXT NOT NULL DEFAULT 'pending',
  full_name TEXT,
  email TEXT,
  phone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT customers_identification_check CHECK (identification_status IN ('pending', 'identified')),
  CONSTRAINT customers_identified_has_name CHECK (
    identification_status = 'pending' OR (full_name IS NOT NULL AND btrim(full_name) <> '')
  )
);

CREATE TABLE ops.reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  public_code TEXT UNIQUE,
  customer_id UUID REFERENCES ops.customers (id),
  channel_id UUID NOT NULL REFERENCES ops.channels (id),
  external_code TEXT,
  booking_status TEXT NOT NULL DEFAULT 'draft',
  payment_ops_status TEXT NOT NULL DEFAULT 'unpaid',
  currency TEXT NOT NULL DEFAULT 'USD',
  sale_amount NUMERIC(12, 2),
  commission_amount NUMERIC(12, 2),
  cost_amount NUMERIC(12, 2),
  margin_amount NUMERIC(12, 2),
  notes TEXT,
  is_incomplete BOOLEAN NOT NULL DEFAULT true,
  cancelled_at TIMESTAMPTZ,
  created_by UUID REFERENCES ops.users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT reservations_booking_status CHECK (booking_status IN (
    'draft', 'pending_confirmation', 'confirmed', 'cancelled', 'no_show'
  )),
  CONSTRAINT reservations_payment_ops_status CHECK (payment_ops_status IN (
    'unpaid', 'deposit', 'paid', 'invoiced', 'refunded'
  )),
  CONSTRAINT reservations_cancel_consistency CHECK (
    (booking_status = 'cancelled') = (cancelled_at IS NOT NULL)
  )
);

-- Duplicate detection: same sales channel + external reference (GYG, Buquebus, etc.)
CREATE UNIQUE INDEX reservations_channel_external_uidx
  ON ops.reservations (channel_id, external_code)
  WHERE external_code IS NOT NULL AND btrim(external_code) <> '';

CREATE INDEX reservations_customer_idx ON ops.reservations (customer_id);
CREATE INDEX reservations_status_idx ON ops.reservations (booking_status);

CREATE TABLE ops.departures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  language TEXT,
  starts_at TIMESTAMPTZ,
  starts_at_is_tentative BOOLEAN NOT NULL DEFAULT false,
  duration_minutes INTEGER,
  meeting_point TEXT,
  capacity INTEGER,
  status TEXT NOT NULL DEFAULT 'scheduled',
  notes_ops TEXT,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT departures_lang CHECK (language IS NULL OR language IN ('en', 'es', 'pt')),
  CONSTRAINT departures_status CHECK (status IN (
    'scheduled', 'confirmed', 'in_progress', 'completed', 'cancelled'
  )),
  CONSTRAINT departures_duration CHECK (duration_minutes IS NULL OR duration_minutes > 0),
  CONSTRAINT departures_capacity CHECK (capacity IS NULL OR capacity > 0)
);

CREATE INDEX departures_starts_at_idx ON ops.departures (starts_at);
CREATE INDEX departures_activity_idx ON ops.departures (activity_id);

CREATE TABLE ops.reservation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES ops.reservations (id),
  activity_id UUID NOT NULL REFERENCES ops.activities (id),
  language TEXT,
  requested_start TIMESTAMPTZ,
  requested_start_is_tentative BOOLEAN NOT NULL DEFAULT false,
  duration_minutes INTEGER,
  passenger_count INTEGER,
  passenger_count_pending BOOLEAN NOT NULL DEFAULT true,
  meeting_point TEXT,
  departure_id UUID REFERENCES ops.departures (id),
  currency TEXT NOT NULL DEFAULT 'USD',
  sale_amount NUMERIC(12, 2),
  cost_amount NUMERIC(12, 2),
  commission_amount NUMERIC(12, 2),
  notes TEXT,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT reservation_items_lang CHECK (language IS NULL OR language IN ('en', 'es', 'pt')),
  CONSTRAINT reservation_items_pax CHECK (passenger_count IS NULL OR passenger_count >= 0),
  CONSTRAINT reservation_items_pax_pending CHECK (
    passenger_count_pending = true OR passenger_count IS NOT NULL
  ),
  CONSTRAINT reservation_items_duration CHECK (duration_minutes IS NULL OR duration_minutes > 0)
);

CREATE INDEX reservation_items_reservation_idx ON ops.reservation_items (reservation_id);
CREATE INDEX reservation_items_departure_idx ON ops.reservation_items (departure_id);
CREATE INDEX reservation_items_activity_idx ON ops.reservation_items (activity_id);

-- History of edits and reschedules. Payload must not include passwords; avoid emails/phones.
CREATE TABLE ops.reservation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES ops.reservations (id),
  item_id UUID REFERENCES ops.reservation_items (id),
  actor_user_id UUID REFERENCES ops.users (id),
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT reservation_events_type CHECK (event_type IN (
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
    'customer_linked'
  ))
);

CREATE INDEX reservation_events_reservation_idx ON ops.reservation_events (reservation_id, created_at);

-- Guide assignment history is append-only. Reassignment withdraws the previous row.
CREATE TABLE ops.departure_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  departure_id UUID NOT NULL REFERENCES ops.departures (id),
  guide_id UUID NOT NULL REFERENCES ops.guides (id),
  assignment_role TEXT NOT NULL DEFAULT 'lead',
  assignment_status TEXT NOT NULL DEFAULT 'proposed',
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  superseded_by UUID REFERENCES ops.departure_assignments (id),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT departure_assignments_role CHECK (assignment_role IN ('lead', 'assistant', 'driver')),
  CONSTRAINT departure_assignments_status CHECK (assignment_status IN (
    'proposed', 'accepted', 'declined', 'withdrawn', 'completed'
  ))
);

CREATE INDEX departure_assignments_departure_idx ON ops.departure_assignments (departure_id);
CREATE INDEX departure_assignments_guide_idx ON ops.departure_assignments (guide_id);

-- At most one live (proposed or accepted) assignment per guide per departure.
CREATE UNIQUE INDEX departure_assignments_live_guide_uidx
  ON ops.departure_assignments (departure_id, guide_id)
  WHERE superseded_at IS NULL AND assignment_status IN ('proposed', 'accepted');

-- At most one live lead guide per departure.
CREATE UNIQUE INDEX departure_assignments_live_lead_uidx
  ON ops.departure_assignments (departure_id)
  WHERE superseded_at IS NULL
    AND assignment_role = 'lead'
    AND assignment_status IN ('proposed', 'accepted');

CREATE TABLE ops.departure_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  departure_id UUID NOT NULL REFERENCES ops.departures (id),
  provider_id UUID NOT NULL REFERENCES ops.providers (id),
  cost_amount NUMERIC(12, 2),
  currency TEXT NOT NULL DEFAULT 'USD',
  notes TEXT,
  UNIQUE (departure_id, provider_id)
);

CREATE TABLE ops.guide_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guide_id UUID NOT NULL REFERENCES ops.guides (id),
  period_start DATE,
  period_end DATE,
  amount NUMERIC(12, 2),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'pending',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT guide_settlements_status CHECK (status IN ('pending', 'paid', 'cancelled'))
);

CREATE INDEX guide_settlements_guide_idx ON ops.guide_settlements (guide_id);

CREATE TABLE ops.audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES ops.users (id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_entity_idx ON ops.audit_log (entity_type, entity_id, created_at);

CREATE TABLE ops.import_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES ops.users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT import_jobs_source CHECK (source_kind IN ('csv', 'text', 'email', 'screenshot')),
  CONSTRAINT import_jobs_status CHECK (status IN ('draft', 'previewed', 'committed', 'failed'))
);

-- Future guide-portal notifications. No sender implemented in phase 0.
CREATE TABLE ops.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES ops.users (id),
  kind TEXT NOT NULL,
  body TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT notifications_kind CHECK (kind IN (
    'assignment_proposed', 'assignment_updated', 'departure_cancelled', 'settlement'
  ))
);

INSERT INTO ops.channels (code, name) VALUES
  ('web', 'Web'),
  ('getyourguide', 'GetYourGuide'),
  ('buquebus', 'Buquebus'),
  ('agency', 'Agencia'),
  ('whatsapp', 'WhatsApp'),
  ('email', 'Correo electrónico'),
  ('other', 'Otro');
