import { Router } from "express";
import { getOpsPool } from "./db.js";
import { parseNonNegativeMoney } from "./money.js";
import { requireAllowedOrigin } from "./origin.js";
import { joinPersonName, splitPersonName } from "./person-name.js";
import { PARTNER_PROVIDERS } from "./provider-partners.js";
import { parseProviderLogo } from "./provider-logo.js";
import {
  getGuideAvailability,
  parseUsualAvailability,
  replaceGuideExceptions,
  serializeUsualAvailability
} from "./guide-availability.js";
import { listResponsibleActivities } from "./reservation-service.js";
import { requireOpsSession, requireRole, revokeAllSessionsForUser } from "./session.js";

const LANGUAGES = ["es", "en", "pt"];
const COLLABORATIONS = ["commercial", "service", "both"];
const PORTAL_STATUSES = ["not_linked", "active", "inactive", "pending"];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.(\d{1,6}))?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const LOGOS = PARTNER_PROVIDERS.map(({ name, logoPath }) => ({ path: logoPath, name }));
const LOGO_PATHS = new Set(LOGOS.map(({ path }) => path));
const COMMON_FIELDS = { isActive: "is_active", phone: "phone", email: "email" };
const GUIDES = {
  table: "guides",
  owner: "guide_id",
  order: "display_name",
  units: ["activity", "passenger", "hour"],
  currentUnits: ["activity", "passenger"],
  fields: {
    ...COMMON_FIELDS,
    firstName: "first_name",
    lastName: "last_name",
    displayName: "display_name",
    languages: "languages",
    usualAvailability: "usual_availability"
  }
};
const PROVIDERS = {
  table: "providers",
  owner: "provider_id",
  order: "name",
  units: ["passenger", "service", "group"],
  currentUnits: ["passenger", "service"],
  fields: {
    ...COMMON_FIELDS,
    name: "name",
    contactName: "contact_name",
    website: "website",
    logoPath: "logo_path",
    address: "address",
    internalNotes: "internal_notes",
    collaboration: "collaboration"
  }
};

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function notFound() {
  return Object.assign(new Error("No encontrado."), { statusCode: 404 });
}

function array(value, field) {
  if (!Array.isArray(value)) throw invalid(`${field} debe ser una lista.`);
  return value;
}

function text(value, field, max = 250) {
  if (value === null) return null;
  if (typeof value !== "string" || value.includes("\0") || value.length > max) {
    throw invalid(`${field} no es válido.`);
  }
  return value.trim() || null;
}

function choice(value, options, field) {
  if (!options.includes(value)) throw invalid(`${field} no es válido.`);
  return value;
}

function uuid(value, field) {
  if (typeof value !== "string" || !UUID.test(value)) throw invalid(`${field} no es válido.`);
  return value.toLowerCase();
}

function parseWebsite(value) {
  const website = text(value, "El sitio web", 2048);
  if (website === null) return null;
  try {
    const url = new URL(website);
    if (/^https?:\/\//i.test(website) && url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Report the same validation error for unparsable and disallowed URLs.
  }
  throw invalid("El sitio web no es válido.");
}

function parseInstant(value) {
  const match = typeof value === "string" && ISO_DATE_TIME.exec(value);
  if (match) {
    const [, yearText, monthText, dayText, fraction = ""] = match;
    const [year, month, day] = [Number(yearText), Number(monthText), Number(dayText)];
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const ms = Date.parse(value);
    if (year > 0 && day >= 1 && day <= days[month - 1] && Number.isFinite(ms)) {
      const iso = new Date(ms).toISOString();
      if (iso[0] !== "+" && !iso.startsWith("0000")) return `${iso.slice(0, -1)}${fraction.padEnd(6, "0").slice(3)}Z`;
    }
  }
  throw invalid("La fecha de indisponibilidad no es válida.");
}

function parseBlocks(value) {
  const blocks = new Map();
  for (const range of array(value, "Las indisponibilidades")) {
    const startsAt = parseInstant(range?.startsAt);
    const endsAt = parseInstant(range?.endsAt);
    if (endsAt <= startsAt) throw invalid("La indisponibilidad debe terminar después de su inicio.");
    const kind = range?.kind === "available" ? "available" : "blocked";
    const notes = range?.notes == null || range?.notes === "" ? null : String(range.notes).trim();
    if (notes && notes.length > 500) throw invalid("El motivo es demasiado largo.");
    blocks.set(`${kind}:${startsAt}/${endsAt}`, { startsAt, endsAt, kind, notes });
  }
  return [...blocks.values()];
}

function parseRates(value, profile) {
  const rates = new Map();
  for (const rate of array(value, "Las tarifas")) {
    const activityId = uuid(rate?.activityId, "La experiencia de la tarifa");
    if (rates.has(activityId)) throw invalid("Solo puede haber una tarifa vigente por experiencia.");
    const unit = choice(rate.unit, profile.units, "La unidad de la tarifa");
    const currency = typeof rate.currency === "string" && rate.currency.trim().toUpperCase();
    if (!currency || !/^[A-Z]{3}$/.test(currency)) throw invalid("La moneda de la tarifa no es válida.");
    const raw = rate.amount;
    const parsed =
      typeof raw === "number" || typeof raw === "string" ? parseNonNegativeMoney(raw, "importe de la tarifa") : null;
    const amount = parsed?.replace(/^0+(?=\d)/, "");
    if (!amount || !/^\d{1,10}\.\d{2}$/.test(amount)) throw invalid("El importe de la tarifa no es válido.");
    rates.set(activityId, { activity_id: activityId, amount, currency, unit });
  }
  return rates;
}

function parsePayload(body, profile, before) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("Datos inválidos.");
  const data = {};
  for (const field of Object.keys(profile.fields)) {
    if (!Object.hasOwn(body, field)) continue;
    const value = body[field];
    switch (field) {
      case "isActive":
        if (typeof value !== "boolean") throw invalid("El estado activo no es válido.");
        data.isActive = value;
        break;
      case "languages":
        data.languages = [...new Set(array(value, "Los idiomas").map((lang) => choice(lang, LANGUAGES, "El idioma")))];
        break;
      case "collaboration":
        data.collaboration = choice(value, COLLABORATIONS, "La colaboración");
        break;
      case "logoPath": {
        const path = text(value, "El logo", 2048);
        if (path !== null && !LOGO_PATHS.has(path)) throw invalid("El logo no está disponible.");
        data.logoPath = path;
        break;
      }
      case "website":
        data.website = parseWebsite(value);
        break;
      case "email": {
        const email = text(value, "El correo electrónico", 254)?.toLowerCase() || null;
        if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw invalid("El correo electrónico no es válido.");
        data.email = email;
        break;
      }
      default:
        if (field === "usualAvailability") {
          if (value && typeof value === "object" && !Array.isArray(value)) {
            data.usualAvailability = serializeUsualAvailability({
              ...parseUsualAvailability(value),
              configured: value.configured !== false
            });
            break;
          }
          if (typeof value === "string" && value.trim().startsWith("{")) {
            data.usualAvailability = serializeUsualAvailability(parseUsualAvailability(value));
            break;
          }
        }
        data[field] = text(value, field, ["usualAvailability", "internalNotes"].includes(field) ? 4000 : field === "address" ? 500 : 250);
    }
  }
  if (profile === GUIDES) {
    // The Users screen owns account linkage and activation; portalStatus is a derived DTO field.
    if (Object.hasOwn(body, "portalStatus")) choice(body.portalStatus, PORTAL_STATUSES, "El estado del portal");
    if (!before || "firstName" in data || "lastName" in data || "displayName" in data) {
      const prior = before ? guideNames(before) : {};
      if (before && !before.first_name && !before.last_name && ("firstName" in data || "lastName" in data)) {
        if (!("firstName" in data)) data.firstName = prior.firstName;
        if (!("lastName" in data)) data.lastName = prior.lastName;
      }
      const fullName = joinPersonName(
        "firstName" in data ? data.firstName : prior.firstName,
        "lastName" in data ? data.lastName : prior.lastName
      );
      data.displayName = data.displayName || fullName;
      if (!data.displayName) throw invalid("El nombre es obligatorio.");
    }
  } else if ((!before || "name" in data) && !data.name) {
    throw invalid("El nombre es obligatorio.");
  }

  const activityIds = Object.hasOwn(body, "activityIds")
    ? [...new Set(array(body.activityIds, "Las experiencias").map((id) => uuid(id, "La experiencia")))]
    : undefined;
  const rates = Object.hasOwn(body, "rates") ? parseRates(body.rates, profile) : undefined;
  const blocks = profile === GUIDES && Object.hasOwn(body, "unavailability")
    ? parseBlocks(body.unavailability)
    : undefined;
  const uploadedLogo = profile === PROVIDERS && Object.hasOwn(body, "logoUpload")
    ? parseProviderLogo(body.logoUpload) : null;
  if (uploadedLogo) data.logoPath = null;
  return { data, activityIds, rates, blocks, uploadedLogo };
}

function guideNames(row) {
  const names = row.first_name || row.last_name
    ? { firstName: row.first_name, lastName: row.last_name }
    : splitPersonName(row.display_name);
  return { firstName: names.firstName || null, lastName: names.lastName || null };
}

function toItem(row, profile) {
  const common = {
    id: row.id,
    isActive: row.is_active,
    phone: row.phone,
    email: row.email,
    activityIds: row.activity_ids,
    rates: row.rates
  };
  if (profile === PROVIDERS) {
    return {
      ...common,
      name: row.name,
      contactName: row.contact_name,
      website: row.website,
      address: row.address,
      internalNotes: row.internal_notes,
      logoPath: row.logo_path,
      hasUploadedLogo: row.has_uploaded_logo,
      collaboration: row.collaboration
    };
  }
  return {
    ...common,
    ...guideNames(row),
    displayName: row.display_name,
    languages: row.languages,
    usualAvailability: row.usual_availability,
    usual: parseUsualAvailability(row.usual_availability),
    unavailability: (row.unavailability || []).filter((range) => !range.kind || range.kind === "blocked"),
    exceptions: row.unavailability || [],
    conflicts: row.conflicts || [],
    portalStatus: row.portal_status
  };
}

async function getItems(db, profile, id = null) {
  const guide = profile === GUIDES;
  const owner = profile.owner;
  const profileFields = [...new Set(Object.values(profile.fields))].map((column) => `p.${column}`).join(", ");
  const guideFields = guide ? `,
    CASE WHEN u.id IS NULL THEN 'not_linked'
         WHEN NOT p.is_active OR NOT u.is_active THEN 'inactive'
         WHEN u.must_change_password THEN 'pending'
         ELSE 'active' END AS portal_status,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', b.id, 'kind', b.kind, 'startsAt', b.starts_at, 'endsAt', b.ends_at, 'notes', b.notes
      ) ORDER BY b.starts_at, b.ends_at, b.id)
      FROM ops.guide_availability b WHERE b.guide_id = p.id
    ), '[]'::jsonb) AS unavailability` : "";
  const result = await db.query(
    `SELECT p.id, ${profileFields},
       ${guide ? "" : "(p.logo_bytes IS NOT NULL) AS has_uploaded_logo,"}
       ARRAY(SELECT a.activity_id FROM ops.${guide ? "guide" : "provider"}_activities a
             WHERE a.${owner} = p.id ORDER BY a.activity_id) AS activity_ids,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'activityId', r.activity_id, 'amount', r.amount::text, 'currency', r.currency, 'unit', r.unit
         ) ORDER BY r.activity_id)
         FROM ops.responsible_rate_history r WHERE r.${owner} = p.id AND r.valid_to IS NULL
       ), '[]'::jsonb) AS rates
       ${guideFields}
     FROM ops.${profile.table} p
     ${guide ? "LEFT JOIN ops.users u ON u.id = p.user_id AND u.role = 'guide'" : ""}
     ${id === null ? "" : "WHERE p.id = $1"}
     ORDER BY p.${profile.order}, p.id`,
    id === null ? [] : [id]
  );
  const items = result.rows.map((row) => toItem(row, profile));
  if (guide && id && items[0]) {
    const availability = await getGuideAvailability(db, id);
    items[0].usual = availability.usual;
    items[0].exceptions = availability.exceptions;
    items[0].unavailability = availability.exceptions.filter((row) => row.kind === "blocked");
    items[0].conflicts = availability.conflicts;
  }
  return items;
}

async function futureAssignmentCount(db, profile, id) {
  const { summary } = await listResponsibleActivities(db, { kind: profile === GUIDES ? "guide" : "provider", id });
  return summary.upcoming;
}

async function storeActivities(db, profile, id, fields, before) {
  const { data, activityIds } = fields;
  const guide = profile === GUIDES;
  const table = guide ? "guide_activities" : "provider_activities";
  if (activityIds !== undefined) {
    await db.query(`DELETE FROM ops.${table} WHERE ${profile.owner} = $1 AND NOT (activity_id = ANY($2::uuid[]))`, [
      id,
      activityIds
    ]);
    await db.query(
      `INSERT INTO ops.${table} (${profile.owner}, activity_id)
       SELECT $1, activity_id FROM unnest($2::uuid[]) AS a(activity_id) ON CONFLICT DO NOTHING`,
      [id, activityIds]
    );
  }
  if (guide && (activityIds !== undefined || "languages" in data)) {
    const languages = data.languages ?? before?.languages ?? [];
    await db.query(
      `DELETE FROM ops.guide_capabilities c
       WHERE c.guide_id = $1 AND (
         NOT (c.language = ANY($2::text[])) OR NOT EXISTS (
           SELECT 1 FROM ops.guide_activities a WHERE a.guide_id = c.guide_id AND a.activity_id = c.activity_id
         )
       )`,
      [id, languages]
    );
    await db.query(
      `INSERT INTO ops.guide_capabilities (guide_id, activity_id, language)
       SELECT a.guide_id, a.activity_id, l.language
       FROM ops.guide_activities a CROSS JOIN unnest($2::text[]) AS l(language)
       WHERE a.guide_id = $1 ON CONFLICT DO NOTHING`,
      [id, languages]
    );
  }
}

async function storeBlocks(db, id, blocks, actorUserId) {
  if (blocks === undefined) return;
  await replaceGuideExceptions(db, { guideId: id, exceptions: blocks, actorUserId });
}

async function storeRates(db, profile, id, rates) {
  if (rates === undefined) return;
  const owner = profile.owner;
  const { rows } = await db.query(
    `SELECT activity_id, amount::text, currency, unit
     FROM ops.responsible_rate_history WHERE ${owner} = $1 AND valid_to IS NULL`,
    [id]
  );
  const retire = [];
  const insert = new Map(rates);
  for (const old of rows) {
    const same = rates.get(old.activity_id);
    if (same && old.amount === same.amount && old.currency === same.currency && old.unit === same.unit) {
      insert.delete(old.activity_id);
    } else {
      retire.push(old.activity_id);
    }
  }
  if (!insert.size && !retire.length) return;
  for (const { currency, unit } of insert.values()) {
    if (!["USD", "UYU"].includes(currency) || !profile.currentUnits.includes(unit)) {
      throw invalid("Las tarifas nuevas o modificadas deben estar en USD o UYU y ser por persona o fijas por servicio.");
    }
  }
  const stamp = await db.query(
    `SELECT GREATEST(clock_timestamp(), max(valid_to), max(valid_from) + interval '1 microsecond')::text AS at
     FROM ops.responsible_rate_history WHERE ${owner} = $1`,
    [id]
  );
  const at = stamp.rows[0].at;
  if (retire.length) {
    await db.query(
      `UPDATE ops.responsible_rate_history SET valid_to = $2
       WHERE ${owner} = $1 AND valid_to IS NULL AND activity_id = ANY($3::uuid[])`,
      [id, at, retire]
    );
  }
  if (insert.size) {
    await db.query(
      `INSERT INTO ops.responsible_rate_history (${owner}, activity_id, amount, currency, unit, valid_from)
       SELECT $1, r.activity_id, r.amount, r.currency, r.unit, $2
       FROM jsonb_to_recordset($3::jsonb) AS r(activity_id uuid, amount numeric, currency text, unit text)`,
      [id, at, JSON.stringify([...insert.values()])]
    );
  }
}

async function saveProfile(db, profile, body, id = null, actor = null) {
  let before;
  if (id !== null) {
    const result = await db.query(`SELECT * FROM ops.${profile.table} WHERE id = $1 FOR UPDATE`, [id]);
    before = result.rows[0];
    if (!before) throw notFound();
  }
  const fields = parsePayload(body, profile, before);
  const { data, activityIds, rates, blocks, uploadedLogo } = fields;
  const deactivating = before?.is_active && data.isActive === false;
  if (deactivating && body.confirmDeactivate !== true) {
    const futureCount = await futureAssignmentCount(db, profile, id);
    throw Object.assign(new Error("Confirmá la baja. Las asignaciones existentes no se modificarán."), {
      statusCode: 409,
      code: "CONFIRM_DEACTIVATION",
      futureCount
    });
  }
  const refs = [...new Set([...(activityIds ?? []), ...(rates?.keys() ?? [])])];
  if (refs.length) {
    const result = await db.query(`SELECT id FROM ops.activities WHERE id = ANY($1::uuid[])`, [refs]);
    if (result.rows.length !== refs.length) throw invalid("Una de las experiencias no existe.");
  }

  const keys = Object.keys(data);
  const columns = keys.map((key) => profile.fields[key]);
  const values = keys.map((key) => data[key]);
  if (profile === PROVIDERS && (uploadedLogo || "logoPath" in data)) {
    columns.push("logo_bytes", "logo_content_type");
    values.push(uploadedLogo?.bytes ?? null, uploadedLogo?.contentType ?? null);
  }
  if (!before) {
    const result = await db.query(
      `INSERT INTO ops.${profile.table} (${columns.join(", ")})
       VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      values
    );
    id = result.rows[0].id;
  } else {
    const setters = columns.map((col, i) => `${col} = $${i + 2}`);
    await db.query(
      `UPDATE ops.${profile.table} SET ${[...setters, "updated_at = now()"].join(", ")} WHERE id = $1`,
      [id, ...values]
    );
  }
  if (deactivating && profile === GUIDES && before.user_id) {
    const result = await db.query(
      `UPDATE ops.users SET is_active = false, disabled_at = COALESCE(disabled_at, now()), updated_at = now()
       WHERE id = $1 AND role = 'guide' RETURNING id`,
      [before.user_id]
    );
    if (result.rows[0]) await revokeAllSessionsForUser(result.rows[0].id, db);
  }
  await storeActivities(db, profile, id, fields, before);
  if (profile === GUIDES) await storeBlocks(db, id, blocks, actor?.id);
  await storeRates(db, profile, id, rates);
  const item = (await getItems(db, profile, id))[0];
  if (profile === GUIDES && item) {
    const availability = await getGuideAvailability(db, item.id);
    item.usual = availability.usual;
    item.exceptions = availability.exceptions;
    item.unavailability = availability.exceptions.filter((row) => row.kind === "blocked");
    item.conflicts = availability.conflicts;
  }
  return item;
}

function route(handler, { transaction = false, status = 200 } = {}) {
  return async (req, res, next) => {
    const pool = getOpsPool();
    if (!pool) return res.status(503).json({ error: "Operaciones no configuradas." });
    let client;
    try {
      if (transaction) {
        client = await pool.connect();
        await client.query("BEGIN");
      }
      const body = await handler(client || pool, req);
      if (client) await client.query("COMMIT");
      return res.status(status).json(body);
    } catch (err) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (err.statusCode && err.statusCode < 500) {
        const body = { error: err.message };
        if (err.code === "CONFIRM_DEACTIVATION") {
          body.code = err.code;
          body.futureCount = err.futureCount;
        }
        return res.status(err.statusCode).json(body);
      }
      if (err.code === "23503") return res.status(400).json({ error: "Una de las experiencias no existe." });
      return next(err);
    } finally {
      client?.release();
    }
  };
}

export function createPeopleRouter() {
  const router = Router();
  router.use(requireAllowedOrigin, requireOpsSession, requireRole("admin", "operations"));
  router.get("/logos", (_req, res) => res.json({ items: LOGOS }));
  router.get("/providers/:id/logo", async (req, res, next) => {
    try {
      const { rows: [logo] } = await getOpsPool().query(
        `SELECT logo_bytes, logo_content_type FROM ops.providers WHERE id = $1 AND logo_bytes IS NOT NULL`,
        [uuid(req.params.id, "El identificador")]
      );
      if (!logo) return res.sendStatus(404);
      return res.set({
        "Content-Type": logo.logo_content_type,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-site"
      }).send(logo.logo_bytes);
    } catch (error) {
      if (error.statusCode === 400) return res.sendStatus(400);
      return next(error);
    }
  });
  for (const profile of [GUIDES, PROVIDERS]) {
    const path = `/${profile.table}`;
    router.get(`${path}/:id/activities`, route(async (db, req) => {
      const id = uuid(req.params.id, "El identificador");
      if (!(await db.query(`SELECT 1 FROM ops.${profile.table} WHERE id = $1`, [id])).rowCount) throw notFound();
      return listResponsibleActivities(db, { kind: profile === GUIDES ? "guide" : "provider", id }, req.query, {
        administrative: true
      });
    }));
    router.get(path, route(async (db) => ({ items: await getItems(db, profile) })));
    router.post(path, route(async (db, req) => ({ item: await saveProfile(db, profile, req.body, null, req.opsUser) }), {
      transaction: true,
      status: 201
    }));
    router.get(`${path}/:id`, route(async (db, req) => {
      const [item] = await getItems(db, profile, uuid(req.params.id, "El identificador"));
      if (!item) throw notFound();
      return { item };
    }));
    router.patch(`${path}/:id`, route(async (db, req) => ({
      item: await saveProfile(db, profile, req.body, uuid(req.params.id, "El identificador"), req.opsUser)
    }), { transaction: true }));
  }
  return router;
}
