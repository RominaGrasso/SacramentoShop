-- Phase 1 auth: hashed opaque sessions, idle+max lifetime, persisted rate limits, security log.
-- Do not store passwords, session secrets, or reset tokens in plaintext.

ALTER TABLE ops.sessions
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS csrf_hash TEXT,
  ADD COLUMN IF NOT EXISTS max_expires_at TIMESTAMPTZ;

UPDATE ops.sessions
SET max_expires_at = created_at + INTERVAL '24 hours'
WHERE max_expires_at IS NULL;

ALTER TABLE ops.sessions
  ALTER COLUMN max_expires_at SET DEFAULT now() + INTERVAL '24 hours';

ALTER TABLE ops.sessions
  ALTER COLUMN max_expires_at SET NOT NULL;

UPDATE ops.sessions
SET csrf_hash = encode(gen_random_bytes(16), 'hex')
WHERE csrf_hash IS NULL OR csrf_hash = '';

ALTER TABLE ops.sessions
  ALTER COLUMN csrf_hash SET NOT NULL;

CREATE INDEX IF NOT EXISTS sessions_last_seen_idx
  ON ops.sessions (last_seen_at)
  WHERE revoked_at IS NULL;

ALTER TABLE ops.users
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS ops.auth_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip TEXT NOT NULL,
  email_norm TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  CONSTRAINT auth_attempts_outcome_check CHECK (outcome IN ('failure', 'success', 'rate_limited'))
);

CREATE INDEX IF NOT EXISTS auth_attempts_ip_created_idx
  ON ops.auth_attempts (ip, created_at DESC);

CREATE INDEX IF NOT EXISTS auth_attempts_email_created_idx
  ON ops.auth_attempts (email_norm, created_at DESC);

CREATE TABLE IF NOT EXISTS ops.security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_type TEXT NOT NULL,
  user_id UUID REFERENCES ops.users (id),
  actor_user_id UUID REFERENCES ops.users (id),
  ip TEXT,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS security_events_created_idx ON ops.security_events (created_at DESC);
CREATE INDEX IF NOT EXISTS security_events_type_idx ON ops.security_events (event_type, created_at DESC);

-- Least-privilege notes only: production GRANT is documented, not applied here.
COMMENT ON TABLE ops.auth_attempts IS 'Failed/success login windows for rate limiting; survives Render sleep. No passwords or tokens.';
COMMENT ON TABLE ops.security_events IS 'Security audit. metadata must never include passwords, tokens, cookies, or session ids.';
COMMENT ON COLUMN ops.sessions.token_hash IS 'SHA-256 of the opaque session identifier. The identifier itself is never stored.';
COMMENT ON COLUMN ops.sessions.csrf_hash IS 'SHA-256 of the per-session CSRF secret.';
