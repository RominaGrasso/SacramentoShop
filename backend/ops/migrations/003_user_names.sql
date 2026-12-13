-- Phase 1: given name / family name on ops.users.
-- Existing display_name is split once for backfill. Guide profile name remains source of truth when linked.

ALTER TABLE ops.users
  ADD COLUMN IF NOT EXISTS first_name TEXT,
  ADD COLUMN IF NOT EXISTS last_name TEXT;

UPDATE ops.users
SET
  first_name = CASE
    WHEN first_name IS NOT NULL AND btrim(first_name) <> '' THEN first_name
    WHEN display_name IS NULL OR btrim(display_name) = '' THEN NULL
    WHEN position(' ' IN btrim(display_name)) = 0 THEN btrim(display_name)
    ELSE split_part(btrim(display_name), ' ', 1)
  END,
  last_name = CASE
    WHEN last_name IS NOT NULL AND btrim(last_name) <> '' THEN last_name
    WHEN display_name IS NULL OR btrim(display_name) = '' THEN NULL
    WHEN position(' ' IN btrim(display_name)) = 0 THEN NULL
    ELSE nullif(btrim(substr(btrim(display_name), position(' ' IN btrim(display_name)) + 1)), '')
  END
WHERE first_name IS NULL OR last_name IS NULL;

COMMENT ON COLUMN ops.users.first_name IS 'Given name. If the user is linked to ops.guides, prefer guides.display_name for presentation.';
COMMENT ON COLUMN ops.users.last_name IS 'Family name.';
