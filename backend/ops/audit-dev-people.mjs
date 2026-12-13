import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import { createOpsPool } from "./db.js";
import { backendEnvPath } from "../load-env.js";

const config = dotenv.parse(readFileSync(backendEnvPath()));
const endpoint = new URL(config.DATABASE_URL);
if (process.env.NODE_ENV === "production" || config.NODE_ENV === "production" ||
    process.env.OPS_PROD_CATALOG === "1" ||
    !endpoint.hostname.endsWith(".neon.tech") || endpoint.hostname !== process.env.OPS_DEVELOPMENT_HOST) {
  throw new Error("Confirmá el hostname de la rama Neon development en OPS_DEVELOPMENT_HOST. No se usa DATABASE_URL heredada.");
}
const args = process.argv.slice(2);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const approved = args[0]?.startsWith("--apply=") ? [...new Set(args[0].slice(8).split(","))] : [];
if (args.length > 1 || args.length && (!approved.length || approved.some((id) => !uuid.test(id)))) {
  throw new Error("Ejecutá sin argumentos para informar, o --apply=UUID,UUID con la lista expresamente aprobada.");
}

const pool = createOpsPool(endpoint.href);
const client = await pool.connect();
try {
  await client.query(approved.length ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN READ ONLY");
  if (approved.length) {
    await client.query("SET LOCAL lock_timeout = '4s'");
    // Protect the profile identity and its FK checks during revalidation; never cascade.
    await client.query("LOCK TABLE ops.guides, ops.providers IN SHARE ROW EXCLUSIVE MODE");
  }
  const { rows: [marker] } = await client.query(`
    SELECT EXISTS (SELECT 1 FROM ops.reservations WHERE external_code = 'GYG-FAKE-1001') AS uat,
           EXISTS (SELECT 1 FROM ops.providers WHERE partner_key IS NOT NULL) AS catalog
  `);
  if (!marker.uat || !marker.catalog) throw new Error("No se encontraron los marcadores del catálogo y las reservas UAT de development.");
  const { rows } = await client.query(`
    WITH runs AS (
      SELECT a.id AS activity_id, a.created_at, substring(a.slug FROM 9) AS token
      FROM ops.activities a JOIN ops.users u
        ON u.email = 'res.admin.' || substring(a.slug FROM 9) || '@example.test'
      WHERE a.slug ~ '^walking-[a-z0-9]+$' AND a.name = 'Walking fake'
        AND abs(extract(epoch FROM a.created_at - u.created_at)) < 60
    ), auth_runs AS (
      SELECT g.id, g.created_at
      FROM ops.guides g JOIN ops.users u ON u.id = g.user_id
      WHERE g.display_name = 'Guía propio test' AND u.email ~ '^guide\\.[0-9]+-[a-f0-9]+@example\\.test$'
        AND EXISTS (SELECT 1 FROM ops.users a WHERE a.email = regexp_replace(u.email, '^guide\\.', 'admin.'))
    ), guides AS (
      SELECT g.id, g.display_name AS label, g.updated_at = g.created_at AS original, g.user_id,
             CASE WHEN EXISTS (SELECT 1 FROM auth_runs a WHERE a.id = g.id) THEN 'Cuenta y cohorte exactas de auth.test.mjs'
                  WHEN g.display_name = 'Otro guía ficticio' AND g.user_id IS NULL AND EXISTS (
                    SELECT 1 FROM auth_runs a WHERE a.created_at >= g.created_at AND a.created_at - g.created_at < interval '2 seconds'
                  ) THEN 'Perfil hermano creado en la misma ventana que la cuenta de auth.test.mjs'
                  WHEN EXISTS (SELECT 1 FROM runs a JOIN ops.departures d ON d.activity_id = a.activity_id
                    JOIN ops.departure_assignments x ON x.departure_id = d.id AND x.guide_id = g.id
                    WHERE g.display_name ~ ('^(Nela|Selena|Carlos|Guía portal|Guía previa|Otro|Guía nueva|Board) ' || a.token || '$')
                      AND x.created_at >= a.created_at AND g.created_at BETWEEN a.created_at AND a.created_at + interval '10 minutes'
                  ) THEN 'Salida, experiencia y cohorte exactas de reservations.test.mjs'
             END AS evidence
      FROM ops.guides g
    ), providers AS (
      SELECT p.id, p.name AS label, p.updated_at = p.created_at AS original,
             CASE WHEN EXISTS (SELECT 1 FROM runs a
                 JOIN ops.departures d ON d.activity_id = a.activity_id
                 JOIN ops.departure_providers x ON x.departure_id = d.id AND x.provider_id = p.id
                 WHERE p.name ~ ('^(Bodega|Board) ' || a.token || '$')
                   AND p.created_at BETWEEN a.created_at AND a.created_at + interval '10 minutes'
             ) THEN 'Salida, experiencia y cohorte exactas de reservations.test.mjs' END AS evidence
      FROM ops.providers p
      WHERE p.partner_key IS NULL AND p.logo_path IS NULL AND p.logo_bytes IS NULL
    )
    SELECT 'guide' AS kind, g.id, g.label, g.evidence, g.original, g.user_id IS NOT NULL AS linked_user,
           (SELECT count(*)::int FROM ops.departure_assignments x WHERE x.guide_id = g.id) AS assignments,
           (SELECT count(DISTINCT x.departure_id)::int FROM ops.departure_assignments x WHERE x.guide_id = g.id) AS departures,
           (SELECT count(*)::int FROM ops.reservations r WHERE r.collection_guide_id = g.id OR EXISTS (
               SELECT 1 FROM ops.reservation_items i JOIN ops.departure_assignments x ON x.departure_id=i.departure_id
               WHERE i.reservation_id=r.id AND x.guide_id=g.id
           )) AS reservations,
           ((SELECT count(*) FROM ops.guide_availability WHERE guide_id=g.id) +
            (SELECT count(*) FROM ops.guide_activities WHERE guide_id=g.id) +
            (SELECT count(*) FROM ops.guide_capabilities WHERE guide_id=g.id) +
            (SELECT count(*) FROM ops.responsible_rate_history WHERE guide_id=g.id) +
            (SELECT count(*) FROM ops.guide_settlements WHERE guide_id=g.id) +
            (SELECT count(*) FROM ops.audit_log WHERE entity_id=g.id))::int AS other
    FROM guides g WHERE g.evidence IS NOT NULL
    UNION ALL
    SELECT 'provider', p.id, p.label, p.evidence, p.original, false,
           (SELECT count(*)::int FROM ops.departure_providers x WHERE x.provider_id=p.id),
           (SELECT count(*)::int FROM ops.departure_providers x WHERE x.provider_id=p.id),
           (SELECT count(DISTINCT i.reservation_id)::int FROM ops.reservation_items i
            WHERE i.responsible_provider_id=p.id OR EXISTS (SELECT 1 FROM ops.departure_providers x
              WHERE x.departure_id=i.departure_id AND x.provider_id=p.id)),
           ((SELECT count(*) FROM ops.provider_activities WHERE provider_id=p.id) +
            (SELECT count(*) FROM ops.responsible_rate_history WHERE provider_id=p.id) +
            (SELECT count(*) FROM ops.audit_log WHERE entity_id=p.id))::int
    FROM providers p WHERE p.evidence IS NOT NULL
    ORDER BY kind, label, id
  `);
  const safe = (row) => row.original && !row.linked_user && !row.assignments && !row.departures && !row.reservations && !row.other;
  const proposed = rows.filter(safe);
  const retained = rows.filter((row) => !safe(row));
  let result;
  if (!approved.length) {
    const { rows: [inventory] } = await client.query(`
      SELECT (SELECT count(*)::int FROM ops.guides) AS guides, count(*)::int AS providers,
             count(*) FILTER (WHERE partner_key IS NOT NULL OR logo_path IS NOT NULL OR logo_bytes IS NOT NULL)::int AS protected_providers
      FROM ops.providers
    `);
    result = { inventory, proposed, retained };
  } else {
    let deleted = 0;
    for (const id of approved) {
      const { rows: present } = await client.query(`
        SELECT 'guide' AS kind FROM ops.guides WHERE id=$1 UNION ALL SELECT 'provider' FROM ops.providers WHERE id=$1
      `, [id]);
      if (!present.length) continue; // An approved retry after a successful removal changes nothing.
      if (present.length !== 1 || !proposed.some((row) => row.id === id && row.kind === present[0].kind)) {
        throw new Error(`Perfil ${id} fuera de la propuesta segura o con nuevas dependencias; no se eliminó nada.`);
      }
      deleted += (await client.query(`DELETE FROM ops.${present[0].kind === "guide" ? "guides" : "providers"} WHERE id=$1`, [id])).rowCount;
    }
    result = { deleted };
  }
  await client.query("COMMIT");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
