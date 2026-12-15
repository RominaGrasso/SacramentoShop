-- Repair only: link the three confirmed production pairs.
-- Neon SQL Editor: paste and run the whole script once.
-- RAISE EXCEPTION rolls back the entire transaction.

BEGIN;

DO $$
DECLARE
  updated integer;
  audited integer;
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
  SELECT g.id, u.id, plan.guide_name, u.email
  FROM (
    VALUES
      ('Adrián Verde'::text, 'averdemorales@outlook.com'::text),
      ('Nela Carbajal'::text, 'nelaca18@hotmail.com'::text),
      ('Carlos Luzardo'::text, 'cluzardo809@gmail.com'::text)
  ) AS plan(guide_name, user_email)
  JOIN ops.guides g
    ON g.display_name = plan.guide_name
  JOIN ops.users u
    ON lower(u.email) = lower(plan.user_email);

  SELECT count(*) INTO pair_count FROM ops_guide_link_pairs;
  IF pair_count <> 3 THEN
    RAISE EXCEPTION 'Se esperaban 3 pares confirmados, hay %. Verificar nombres de ficha y emails.', pair_count;
  END IF;

  SELECT plan.guide_name INTO bad
  FROM (
    VALUES
      ('Adrián Verde'),
      ('Nela Carbajal'),
      ('Carlos Luzardo')
  ) AS plan(guide_name)
  LEFT JOIN ops_guide_link_pairs p ON p.guide_name = plan.guide_name
  WHERE p.guide_id IS NULL
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'No se armó el par de %', bad;
  END IF;

  PERFORM 1
  FROM ops.guides g
  JOIN ops_guide_link_pairs p ON p.guide_id = g.id
  FOR UPDATE OF g;

  PERFORM 1
  FROM ops.users u
  JOIN ops_guide_link_pairs p ON p.user_id = u.id
  FOR UPDATE OF u;

  SELECT g.display_name INTO bad
  FROM ops_guide_link_pairs p
  JOIN ops.guides g ON g.id = p.guide_id
  WHERE g.user_id IS NOT NULL
     OR g.is_active IS NOT TRUE
     OR g.display_name <> p.guide_name
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Ficha no vinculable (inactiva, nombre distinto o ya tiene user_id): %', bad;
  END IF;

  SELECT p.user_email INTO bad
  FROM ops_guide_link_pairs p
  JOIN ops.users u ON u.id = p.user_id
  WHERE u.role <> 'guide'
     OR u.is_active IS NOT TRUE
     OR lower(u.email) <> lower(p.user_email)
     OR (
          COALESCE(u.display_name, '') <> p.guide_name
      AND concat_ws(' ', nullif(u.first_name, ''), nullif(u.last_name, '')) <> p.guide_name
     )
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Cuenta no vinculable (rol, estado, email o nombre distinto a la ficha): %', bad;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM ops.guides g
    JOIN ops_guide_link_pairs p ON g.user_id = p.user_id
  ) THEN
    RAISE EXCEPTION 'Alguna de estas cuentas ya está vinculada a otra ficha';
  END IF;

  UPDATE ops.guides g
  SET user_id = p.user_id,
      updated_at = now()
  FROM ops_guide_link_pairs p
  WHERE g.id = p.guide_id
    AND g.user_id IS NULL
    AND g.is_active
    AND g.display_name = p.guide_name;

  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated <> 3 THEN
    RAISE EXCEPTION 'UPDATE afectó % filas; se aborta (debe ser 3).', updated;
  END IF;

  INSERT INTO ops.security_events (event_type, user_id, actor_user_id, ip, user_agent, metadata)
  SELECT
    'guide_profile_linked',
    p.user_id,
    NULL,
    NULL,
    NULL,
    jsonb_build_object(
      'guideId', p.guide_id::text,
      'guideName', p.guide_name,
      'email', p.user_email,
      'reason', 'repair_unlinked_invite',
      'source', 'neon_sql_editor'
    )
  FROM ops_guide_link_pairs p;

  GET DIAGNOSTICS audited = ROW_COUNT;
  IF audited <> 3 THEN
    RAISE EXCEPTION 'Auditoría insertó % filas; se aborta (debe ser 3).', audited;
  END IF;
END $$;

COMMIT;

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
WHERE (g.display_name, lower(u.email)) IN (
  ('Adrián Verde', 'averdemorales@outlook.com'),
  ('Nela Carbajal', 'nelaca18@hotmail.com'),
  ('Carlos Luzardo', 'cluzardo809@gmail.com')
)
GROUP BY g.display_name, g.id, g.user_id, u.email, u.role, u.is_active
ORDER BY g.display_name;
