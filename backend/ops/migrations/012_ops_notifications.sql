-- Phase 5.5: reuse ops.notifications. The original kind list cannot describe
-- operational results, availability or unassignment, and there is no title,
-- grouping key or related activity. This migration only extends the existing
-- table; it does not rewrite historical rows or expose passenger PII.

ALTER TABLE ops.notifications DROP CONSTRAINT IF EXISTS notifications_kind;
ALTER TABLE ops.notifications
  ADD CONSTRAINT notifications_kind CHECK (kind IN (
    'assignment_proposed',
    'assignment_updated',
    'assignment_removed',
    'departure_cancelled',
    'ops_result',
    'availability_changed',
    'availability_conflict',
    'settlement'
  ));

ALTER TABLE ops.notifications
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS event_key TEXT,
  ADD COLUMN IF NOT EXISTS related_departure_id UUID,
  ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON ops.notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx
  ON ops.notifications (user_id, created_at DESC)
  WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS notifications_event_key_idx
  ON ops.notifications (user_id, event_key, created_at DESC);
