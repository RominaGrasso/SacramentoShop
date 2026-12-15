-- Repair only: link Adrián Verde, Nela Carbajal and Carlos Luzardo to existing guide users.
-- Does not create users/profiles, change passwords, or touch reservations/assignments.
-- Excludes extra guide users (including a test guide account).
-- Neon SQL Editor: run the whole file once. RAISE aborts the transaction.

BEGIN;

DO $$
DECLARE
  updated integer;
  pair_count integer;
  bad text;
BEGIN
  CREATE TEMP TABLE ops_guide_link_pairs (
    guide_id uuid PRIMARY KEY,
    user_id uuid NOT NULL UNIQUE,
    guide_name text NOT NULL,
    user_email text NOT NULL
  ) ON COMMIT DROP;

  INSERT INTO ops_guide_link_pairs (guide_id, user_id, guide_name, user_email)
  SELECT g.id, u.id, g.display_name, u.email
  FROM ops.guides g
  JOIN ops.users u
    ON u.role = 'guide'
   AND u.is_active
   AND (
        u.display_name = g.display_name
     OR concat_ws(' ', nullif(u.first_name, ''), nullif(u.last_name, '')) = g.display_name
   )
  WHERE g.display_name IN ('Adrián Verde', 'Nela Carbajal', 'Carlos Luzardo')
    AND g.is_active
    AND g.user_id IS NULL
    AND u.email NOT ILIKE '%prueba%'
    AND COALESCE(u.display_name, '') NOT ILIKE '%prueba%';

  SELECT count(*) INTO pair_count FROM ops_guide_link_pairs;
  IF pair_count <> 3 THEN
    RAISE EXCEPTION 'Se esperaban 3 pares ficha/cuenta, hay %. Revisar nombres, emails o la cuenta de prueba.', pair_count;
  END IF;

  SELECT p.guide_name INTO bad
  FROM (VALUES ('Adrián Verde'), ('Nela Carbajal'), ('Carlos Luzardo')) AS needed(name)
  LEFT JOIN ops_guide_link_pairs p ON p.guide_name = needed.name
  WHERE p.guide_id IS NULL
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Falta el par para %', bad;
  END IF;

  PERFORM 1 FROM ops.guides g JOIN ops_guide_link_pairs p ON p.guide_id = g.id FOR UPDATE;
  PERFORM 1 FROM ops.users u JOIN ops_guide_link_pairs p ON p.user_id = u.id FOR UPDATE;

  SELECT g.display_name INTO bad
  FROM ops_guide_link_pairs p
  JOIN ops.guides g ON g.id = p.guide_id
  WHERE g.user_id IS NOT NULL OR g.display_name <> p.guide_name OR g.is_active IS NOT TRUE
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Ficha no vinculable: %', bad;
  END IF;

  SELECT p.user_email INTO bad
  FROM ops_guide_link_pairs p
  JOIN ops.users u ON u.id = p.user_id
  WHERE u.role <> 'guide' OR u.is_active IS NOT TRUE OR lower(u.email) <> lower(p.user_email)
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Cuenta no vinculable: %', bad;
  END IF;

  IF EXISTS (
    SELECT 1 FROM ops.guides g
    JOIN ops_guide_link_pairs p ON p.user_id = g.user_id
  ) THEN
    RAISE EXCEPTION 'Algún user_id del plan ya está vinculado a otra ficha';
  END IF;

  UPDATE ops.guides g
  SET user_id = p.user_id, updated_at = now()
  FROM ops_guide_link_pairs p
  WHERE g.id = p.guide_id
    AND g.user_id IS NULL
    AND g.is_active
    AND g.display_name = p.guide_name;

  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated <> 3 THEN
    RAISE EXCEPTION 'UPDATE afectó % filas; se aborta (debe ser 3).', updated;
  END IF;

  INSERT INTO ops.security_events (event_type, user_id, metadata)
  SELECT 'guide_profile_linked', p.user_id,
         jsonb_build_object(
           'guideId', p.guide_id::text,
           'guideName', p.guide_name,
           'email', p.user_email,
           'reason', 'repair_unlinked_invite',
           'source', 'neon_sql_editor'
         )
  FROM ops_guide_link_pairs p;
END $$;

COMMIT;

-- Verificación (correr después; es de solo lectura)
SELECT g.display_name,
       g.id AS guide_id,
       g.user_id,
       u.email,
       u.role,
       u.is_active AS user_active,
       count(da.*) FILTER (
         WHERE da.superseded_at IS NULL
           AND da.assignment_status IN ('proposed', 'accepted', 'completed')
       ) AS assigned_activities
FROM ops.guides g
JOIN ops.users u ON u.id = g.user_id
LEFT JOIN ops.departure_assignments da ON da.guide_id = g.id
WHERE g.display_name IN ('Adrián Verde', 'Nela Carbajal', 'Carlos Luzardo')
GROUP BY g.display_name, g.id, g.user_id, u.email, u.role, u.is_active
ORDER BY g.display_name;
