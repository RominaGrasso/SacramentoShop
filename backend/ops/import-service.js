import {
  auditMetadata,
  buildCommitPlan,
  committedImportStats,
  executeCommitPlan,
  mergeDecisions,
  previewFingerprint,
  publicCommittedJob
} from "./import-commit.js";
import { parseCsv } from "./csv-parse.js";
import { interpretRecords } from "./import-interpret.js";
import { foldMatchText } from "./import-match.js";
import { IMPORT_FIELDS, mappedRecord, normalizeMapping, suggestMapping } from "./import-mapping.js";
import { enrichImportPreview } from "./import-preview-analysis.js";
import { formatImportAssignmentError } from "./import-guide-policy.js";
import { parseReservationText } from "./import-text.js";
import {
  CHANNEL_PENDING_LABEL,
  isChannelPending,
  unidentifiedChannel
} from "./reservation-service.js";

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const WRITE_TABLES = /\b(ops\.)?(reservations|reservation_items|customers|departures|departure_assignments|notifications|reservation_events)\b/i;
const PII_STAT_KEYS = /records|rawtext|text|email|phone|customer|assignee|mapping|headers|notes/i;
export const IMPORT_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export function publicImportFailure(err) {
  if (err?.statusCode) return err;
  const constraint = String(err?.constraint || "");
  const message = String(err?.message || "");
  if (constraint === "reservations_cancel_consistency" || message.includes("reservations_cancel_consistency")) {
    return fail(
      409,
      "No se pudo confirmar la importación: una reserva cancelada debe tener fecha de cancelación. No se crearon reservas."
    );
  }
  if (err?.code === "23514" || /violates check constraint/i.test(message)) {
    return fail(
      409,
      "No se pudo confirmar la importación porque los datos no cumplen una regla de consistencia. No se crearon reservas."
    );
  }
  if (err?.code === "23505") {
    return fail(409, "Ya existe un registro con esos datos. No se confirmó la importación.");
  }
  return fail(409, "No se pudo confirmar la importación. No se crearon reservas.");
}

function queryText(sql) {
  if (typeof sql === "string") return sql;
  if (sql && typeof sql === "object") return String(sql.text || sql.query || "");
  return "";
}

function assertPreviewSql(sql) {
  const text = queryText(sql);
  if (WRITE_TABLES.test(text) && !/^\s*select\b/i.test(text)) {
    throw fail(500, "Error interno.");
  }
}

async function applyPreviewTimeouts(client, queryFn = client.query.bind(client)) {
  try {
    await queryFn("SELECT set_config('statement_timeout', '45000', true), set_config('lock_timeout', '8000', true)");
  } catch {
    /* unit-test clients do not implement SET LOCAL */
  }
}

async function loadChannel(client, channelIdOrCode) {
  if (isChannelPending(channelIdOrCode)) return unidentifiedChannel();
  const { rows } = await client.query(
    `SELECT id, code, name FROM ops.channels WHERE is_active = true AND (id::text = $1 OR code = $1) LIMIT 1`,
    [String(channelIdOrCode)]
  );
  if (!rows[0]) throw fail(400, "Canal inválido.");
  return rows[0];
}

async function loadCatalog(client) {
  const { rows } = await client.query(
    `SELECT id, slug, name, operation_kind, default_duration_minutes, default_capacity, is_public_catalog
     FROM ops.activities WHERE is_active = true ORDER BY created_at, name`
  );
  return rows;
}

export function publicJob(row, extras = {}) {
  const stats = row.stats || {};
  if (row.status === "committed" || stats.committed) {
    return publicCommittedJob(row, extras);
  }
  return {
    id: row.id,
    sourceKind: row.source_kind,
    status: row.status,
    discarded: Boolean(stats.discarded),
    channelCode: stats.channelCode || null,
    channelName: stats.channelName || (stats.channelCode ? null : CHANNEL_PENDING_LABEL),
    filename: stats.filename || null,
    delimiter: stats.delimiter || null,
    headers: stats.discarded ? [] : stats.headers || [],
    mapping: stats.discarded ? {} : stats.mapping || {},
    fields: IMPORT_FIELDS,
    counts: stats.counts || { total: 0, valid: 0, incomplete: 0, invalid: 0 },
    fingerprint: stats.fingerprint || extras.fingerprint || null,
    createdAt: row.created_at,
    ...extras
  };
}

export function nonSensitiveImportStats(job) {
  const stats = job?.stats || {};
  const out = {
    discarded: true,
    channelCode: stats.channelCode || null,
    channelName: stats.channelName || (stats.channelCode ? null : CHANNEL_PENDING_LABEL),
    filename: stats.filename || null,
    delimiter: stats.delimiter || null,
    format: stats.format || (job.source_kind === "text" ? "fields" : "csv"),
    charCount: Number.isInteger(stats.charCount) ? stats.charCount : undefined,
    counts: stats.counts || { total: 0, valid: 0, incomplete: 0, invalid: 0 }
  };
  for (const key of Object.keys(out)) {
    if (PII_STAT_KEYS.test(key) && key !== "counts") delete out[key];
  }
  delete out.records;
  delete out.mapping;
  delete out.headers;
  if (!out.filename) delete out.filename;
  if (!out.delimiter) delete out.delimiter;
  if (out.charCount == null) delete out.charCount;
  return out;
}

function buildPreview(headers, records, mapping, context, overrides = {}) {
  const normalized = normalizeMapping(headers, mapping);
  const mapped = records.map((cells) => mappedRecord(headers, cells, normalized));
  const interpreted = interpretRecords(mapped, context, { overrides });
  return { mapping: normalized, ...interpreted };
}

async function analyzedPreview(client, interpreted, context, jobStats = {}) {
  const started = Date.now();
  const analysis = await enrichImportPreview(client, interpreted.rows, context);
  const rows = mergeDecisions(analysis.rows, jobStats.decisions, jobStats.groupDecisions);
  const plan = buildCommitPlan(rows, analysis.groups, jobStats.groupDecisions || {});
  return {
    rows,
    groups: analysis.groups,
    stats: { ...interpreted.stats, ...analysis.summary, ...plan.summary },
    commit: {
      canCommit: plan.canCommit,
      blockers: plan.blockers,
      summary: plan.summary
    },
    timings: { previewMs: Date.now() - started }
  };
}

async function contextFor(client, channel, aliases = {}) {
  const { rows: [pack] } = await client.query(
    `SELECT
       (SELECT json_agg(x ORDER BY created_at, name) FROM (
          SELECT id, slug, name, operation_kind, default_duration_minutes, default_capacity, is_public_catalog, created_at
          FROM ops.activities WHERE is_active = true
        ) x) AS catalog,
       (SELECT json_agg(x ORDER BY display_name, id) FROM (
          SELECT id, display_name, first_name, last_name FROM ops.guides WHERE is_active = true
        ) x) AS guides,
       (SELECT json_agg(x ORDER BY name, id) FROM (
          SELECT id, name, contact_name FROM ops.providers
          WHERE is_active AND collaboration IN ('service','both')
        ) x) AS providers,
       (SELECT json_agg(x ORDER BY name, id) FROM (
          SELECT id, code, name FROM ops.channels WHERE is_active = true
        ) x) AS channels`
  );
  return {
    channel,
    catalog: pack?.catalog || [],
    guides: (pack?.guides || []).map((row) => ({
      id: row.id,
      name: row.display_name,
      first_name: row.first_name,
      last_name: row.last_name,
      kind: "guide"
    })),
    providers: (pack?.providers || []).map((row) => ({
      id: row.id,
      name: row.name,
      contact_name: row.contact_name,
      kind: "provider"
    })),
    channels: pack?.channels || [],
    aliases
  };
}

function lookups(context) {
  return {
    catalog: (context.catalog || []).map((item) => ({
      id: item.id,
      slug: item.slug,
      name: item.name,
      operationKind: item.operation_kind
    })),
    guides: context.guides || [],
    providers: context.providers || [],
    channels: context.channels || []
  };
}

function unmapped(headers, mapping) {
  const used = new Set(Object.values(mapping).filter(Boolean));
  return headers.filter((header) => !used.has(header));
}

async function withPreviewGuard(client, fn) {
  const originalQuery = client.query;
  client.query = (sql, params) => {
    assertPreviewSql(sql);
    return originalQuery.call(client, sql, params);
  };
  try {
    return await fn(originalQuery);
  } finally {
    client.query = originalQuery;
  }
}

async function insertJob(originalQuery, client, { sourceKind, actorId, stats }) {
  const { rows } = await originalQuery.call(
    client,
    `INSERT INTO ops.import_jobs (source_kind, status, stats, created_by)
     VALUES ($1, 'previewed', $2::jsonb, $3)
     RETURNING id, source_kind, status, stats, created_at`,
    [sourceKind, JSON.stringify(stats), actorId]
  );
  return rows[0];
}

function slimRow(row) {
  const record = row?.record;
  if (!record?.importOriginal?.cells) return row;
  const { cells, ...importOriginal } = record.importOriginal;
  return { ...row, record: { ...record, importOriginal } };
}

function present(job, analyzed, context, extras = {}) {
  const stats = job.stats || {};
  return publicJob(job, {
    rows: (analyzed.rows || []).map(slimRow),
    groups: analyzed.groups,
    counts: analyzed.stats,
    commit: analyzed.commit,
    fingerprint: stats.fingerprint || previewFingerprint(stats),
    lookups: lookups(context),
    aliases: context.aliases || stats.aliases || { experiences: {}, assignees: {} },
    timings: analyzed.timings || extras.timings || null,
    ...extras
  });
}

async function previewFromStats(client, job, context) {
  const stats = job.stats || {};
  const overrides = stats.overrides || {};
  if (job.source_kind === "text" || stats.format === "fields") {
    const preview = interpretRecords(stats.records, context, { overrides });
    return analyzedPreview(client, preview, context, stats);
  }
  const preview = buildPreview(stats.headers, stats.records, stats.mapping, context, overrides);
  const analyzed = await analyzedPreview(client, preview, context, stats);
  return { ...analyzed, mapping: preview.mapping };
}

function persistableStats(stats, extras = {}) {
  const next = { ...stats, ...extras };
  next.fingerprint = previewFingerprint(next);
  if (!next.expiresAt) next.expiresAt = new Date(Date.now() + IMPORT_PREVIEW_TTL_MS).toISOString();
  return next;
}

export function importPreviewExpired(job, now = Date.now()) {
  if (!job || job.status === "committed" || job.stats?.committed) return false;
  if (job.status === "failed" || job.stats?.discarded) return false;
  const explicit = Date.parse(job.stats?.expiresAt || "");
  const created = Date.parse(job.created_at);
  const exp = Number.isFinite(explicit) ? explicit : created + IMPORT_PREVIEW_TTL_MS;
  return Number.isFinite(exp) && exp <= now;
}

function expiredStats(job) {
  return { ...nonSensitiveImportStats(job), expired: true, discarded: true };
}

async function markJobExpired(client, job) {
  const stats = expiredStats(job);
  await client.query(
    `UPDATE ops.import_jobs SET status = 'failed', stats = $2::jsonb WHERE id = $1 AND status <> 'committed'`,
    [job.id, JSON.stringify(stats)]
  );
}

export async function expireAbandonedImportJobs(client) {
  const { rows } = await client.query(
    `SELECT id, source_kind, status, stats, created_at
     FROM ops.import_jobs
     WHERE source_kind IN ('csv', 'text') AND status IN ('draft', 'previewed')`
  );
  let expired = 0;
  for (const job of rows) {
    if (!importPreviewExpired(job)) continue;
    await markJobExpired(client, job);
    expired += 1;
  }
  return expired;
}

async function rejectIfUnusable(client, job) {
  const stats = job.stats || {};
  if (job.status === "committed" || stats.committed) return;
  if (job.status === "failed" || stats.discarded || stats.expired) {
    throw fail(409, stats.expired ? "La importación venció. Se eliminó la información personal temporal." : "La importación fue descartada.");
  }
  if (importPreviewExpired(job)) {
    await markJobExpired(client, job);
    throw Object.assign(fail(409, "La importación venció. Se eliminó la información personal temporal."), {
      persistCleanup: true
    });
  }
}

export async function previewCsvImport(client, actor, body = {}) {
  return withPreviewGuard(client, async (originalQuery) => {
    await applyPreviewTimeouts(client, (sql, params) => originalQuery.call(client, sql, params));
    const filename = String(body.filename || "reservas.csv").replace(/[/\\]/g, "").slice(0, 120);
    const channel = await loadChannel(client, body.channelCode || body.channelId);
    const parsed = parseCsv(body.csvText);
    const mapping = Object.keys(body.mapping || {}).length
      ? normalizeMapping(parsed.headers, body.mapping)
      : suggestMapping(parsed.headers);
    const ctx = await contextFor(client, channel);
    const preview = buildPreview(parsed.headers, parsed.records, mapping, ctx);
    const analyzed = await analyzedPreview(client, preview, ctx, {});
    const stats = persistableStats({
      format: "csv",
      filename,
      channelCode: channel.code || null,
      channelName: channel.name || CHANNEL_PENDING_LABEL,
      delimiter: parsed.delimiter,
      headers: parsed.headers,
      records: parsed.records,
      mapping: preview.mapping,
      overrides: {},
      decisions: {},
      groupDecisions: {},
      counts: {
        total: preview.stats.total,
        valid: preview.stats.valid,
        incomplete: preview.stats.incomplete,
        invalid: preview.stats.invalid
      }
    });
    const job = await insertJob(originalQuery, client, { sourceKind: "csv", actorId: actor.id, stats });
    return present(job, analyzed, ctx, { unmappedHeaders: unmapped(parsed.headers, preview.mapping) });
  });
}

export async function previewTextImport(client, actor, body = {}) {
  return withPreviewGuard(client, async (originalQuery) => {
    const channel = await loadChannel(client, body.channelCode || body.channelId);
    const ctx = await contextFor(client, channel);
    const parsed = parseReservationText(body.text, { catalog: ctx.catalog });
    const preview = interpretRecords(parsed.records, ctx);
    const analyzed = await analyzedPreview(client, preview, ctx, {});
    const stats = persistableStats({
      format: "fields",
      channelCode: channel.code || null,
      channelName: channel.name || CHANNEL_PENDING_LABEL,
      charCount: parsed.charCount,
      records: parsed.records,
      overrides: {},
      decisions: {},
      groupDecisions: {},
      counts: {
        total: preview.stats.total,
        valid: preview.stats.valid,
        incomplete: preview.stats.incomplete,
        invalid: preview.stats.invalid
      }
    });
    const job = await insertJob(originalQuery, client, { sourceKind: "text", actorId: actor.id, stats });
    return present(job, analyzed, ctx, { unmappedHeaders: [] });
  });
}

async function loadJob(client, id) {
  if (!UUID.test(String(id || ""))) throw fail(404, "Importación no encontrada.");
  const { rows } = await client.query(
    `SELECT id, source_kind, status, stats, created_by, created_at FROM ops.import_jobs WHERE id = $1`,
    [id]
  );
  if (!rows[0]) throw fail(404, "Importación no encontrada.");
  return rows[0];
}

function assertPreviewable(job) {
  const stats = job.stats || {};
  if (job.status === "failed" || stats.discarded) {
    throw fail(409, "La importación fue descartada.");
  }
  if (job.source_kind === "text" || stats.format === "fields") {
    if (!Array.isArray(stats.records)) throw fail(409, "La importación no tiene datos para previsualizar.");
    return "fields";
  }
  if (!stats.headers || !stats.records) throw fail(409, "La importación no tiene datos para previsualizar.");
  return "csv";
}

export async function getImportPreview(client, actor, id) {
  await applyPreviewTimeouts(client);
  const job = await loadJob(client, id);
  if (job.status === "committed" || job.stats?.committed) return publicCommittedJob(job);
  await rejectIfUnusable(client, job);
  assertPreviewable(job);
  const stats = job.stats || {};
  const channel = await loadChannel(client, stats.channelCode);
  const ctx = await contextFor(client, channel, stats.aliases || {});
  const analyzed = await previewFromStats(client, job, ctx);
  return present(job, analyzed, ctx, {
    unmappedHeaders: stats.format === "fields" || job.source_kind === "text"
      ? []
      : unmapped(stats.headers, stats.mapping)
  });
}

const OVERRIDE_KEYS = new Set([
  "customerName", "phone", "email", "channel", "externalRef", "purchaseDate", "experience",
  "activityDate", "activityTime", "activityEndTime", "durationMinutes", "passengerCount", "language", "modality", "bookingStatus",
  "opsStatus", "assignee", "assigneeId", "meetingPoint", "notes", "amount", "currency",
  "commission", "amountGross", "amountNet", "cashToGuide", "passengerCashDue", "collectionPayee",
  "collectionNotes"
]);

function sanitizeOverrides(input = {}) {
  const out = {};
  for (const [line, patch] of Object.entries(input)) {
    if (!/^\d+$/.test(String(line)) || !patch || typeof patch !== "object") continue;
    const row = {};
    for (const [key, value] of Object.entries(patch)) {
      if (!OVERRIDE_KEYS.has(key)) continue;
      row[key] = value == null ? "" : String(value);
    }
    out[String(line)] = row;
  }
  return out;
}

function sanitizeAliases(input = {}) {
  const experiences = {};
  const assignees = {};
  for (const [raw, slug] of Object.entries(input.experiences || {})) {
    const key = String(raw || "").trim();
    const value = String(slug || "").trim();
    if (key && value && /^[a-z0-9-]+$/.test(value)) experiences[foldMatchText(key) || key] = value;
  }
  for (const [raw, ref] of Object.entries(input.assignees || {})) {
    const key = String(raw || "").trim();
    const value = String(ref || "").trim();
    if (key && /^(guide|provider):[\da-f-]{36}$/i.test(value)) assignees[foldMatchText(key) || key] = value;
  }
  return { experiences, assignees };
}

function sanitizeDecisions(input = {}) {
  const out = {};
  const actions = new Set(["include", "omit", "undecided", "add_experience"]);
  for (const [line, patch] of Object.entries(input)) {
    if (!/^\d+$/.test(String(line)) || !patch || typeof patch !== "object") continue;
    out[String(line)] = {
      action: actions.has(patch.action) ? patch.action : "undecided",
      approveSuggested: patch.approveSuggested === true
    };
  }
  return out;
}

function sanitizeGroupDecisions(input = {}) {
  const out = {};
  for (const [id, value] of Object.entries(input)) {
    if (value === "approve" || value === "reject") out[String(id)] = value;
  }
  return out;
}

export async function remapImportPreview(client, actor, id, mapping) {
  return patchImportPreview(client, actor, id, { mapping });
}

export async function patchImportPreview(client, actor, id, body = {}) {
  const started = Date.now();
  await applyPreviewTimeouts(client);
  const job = await loadJob(client, id);
  if (job.status === "committed") throw fail(409, "La importación ya fue confirmada.");
  await rejectIfUnusable(client, job);
  const format = assertPreviewable(job);
  if (!["draft", "previewed"].includes(job.status)) {
    throw fail(409, "Esta importación ya no admite cambios.");
  }
  const stats = job.stats || {};
  if (body.mapping && (format === "fields" || job.source_kind === "text")) {
    throw fail(409, "El mapeo de columnas aplica solo a importaciones CSV.");
  }
  const aliases = body.aliases
    ? {
      experiences: { ...(stats.aliases?.experiences || {}), ...sanitizeAliases(body.aliases).experiences },
      assignees: { ...(stats.aliases?.assignees || {}), ...sanitizeAliases(body.aliases).assignees }
    }
    : stats.aliases;
  const channel = await loadChannel(client, stats.channelCode);
  const ctx = await contextFor(client, channel, aliases);
  let nextStats = {
    ...stats,
    aliases,
    mapping: body.mapping ? normalizeMapping(stats.headers || [], body.mapping) : stats.mapping,
    overrides: body.overrides ? { ...stats.overrides, ...sanitizeOverrides(body.overrides) } : stats.overrides,
    decisions: body.decisions ? { ...stats.decisions, ...sanitizeDecisions(body.decisions) } : stats.decisions,
    groupDecisions: body.groupDecisions
      ? { ...stats.groupDecisions, ...sanitizeGroupDecisions(body.groupDecisions) }
      : stats.groupDecisions
  };
  if (body.replaceDecisions === true && body.decisions) nextStats.decisions = sanitizeDecisions(body.decisions);
  if (body.replaceGroupDecisions === true && body.groupDecisions) {
    nextStats.groupDecisions = sanitizeGroupDecisions(body.groupDecisions);
  }
  const analyzed = await previewFromStats(client, { ...job, stats: nextStats }, ctx);
  nextStats = persistableStats({
    ...nextStats,
    counts: {
      total: analyzed.stats.total,
      valid: analyzed.stats.valid,
      incomplete: analyzed.stats.incomplete,
      invalid: analyzed.stats.invalid
    }
  });
  const { rows } = await client.query(
    `UPDATE ops.import_jobs SET status = 'previewed', stats = $2::jsonb WHERE id = $1
     RETURNING id, source_kind, status, stats, created_at`,
    [id, JSON.stringify(nextStats)]
  );
  const timings = { previewMs: analyzed.timings?.previewMs, totalMs: Date.now() - started };
  console.info(`[ops-import] PATCH ${id} preview=${timings.previewMs}ms total=${timings.totalMs}ms rows=${analyzed.rows?.length || 0}`);
  return present(rows[0], analyzed, ctx, {
    unmappedHeaders: format === "fields" ? [] : unmapped(stats.headers, nextStats.mapping),
    timings
  });
}

export async function commitImportJob(client, actor, id, body = {}, deps = {}) {
  if (!UUID.test(String(id || ""))) throw fail(404, "Importación no encontrada.");
  const locked = await client.query(
    `SELECT id, source_kind, status, stats, created_by, created_at FROM ops.import_jobs WHERE id = $1 FOR UPDATE`,
    [id]
  );
  const job = locked.rows[0];
  if (!job) throw fail(404, "Importación no encontrada.");
  if (job.status === "committed" || job.stats?.committed) return publicCommittedJob(job);
  await rejectIfUnusable(client, job);
  assertPreviewable(job);
  const stats = job.stats || {};
  const currentFingerprint = previewFingerprint(stats);
  if (body.fingerprint && body.fingerprint !== currentFingerprint) {
    throw fail(409, "La vista previa cambió. Recargá y reintentá.");
  }
  const channel = await loadChannel(client, stats.channelCode);
  const ctx = await contextFor(client, channel, stats.aliases || {});
  const analyzed = await previewFromStats(client, job, ctx);
  const plan = buildCommitPlan(analyzed.rows, analyzed.groups, stats.groupDecisions || {});
  if (!plan.canCommit) {
    const message = plan.blockers[0] || "Hay registros pendientes de revisión.";
    const match = String(message).match(/^Fila (\d+)/);
    const row = analyzed.rows.find((item) => Number(item.line) === Number(match?.[1]));
    if (row) throw formatImportAssignmentError({ message, warnings: row.responsible?.issues }, row);
    throw fail(409, message);
  }
  let executed;
  try {
    executed = await executeCommitPlan(client, actor, plan, analyzed.groups, deps);
  } catch (err) {
    throw publicImportFailure(err);
  }
  const reservationIds = executed.reservations.map((bundle) => bundle.reservation?.id || bundle.id).filter(Boolean);
  const publicCodes = executed.reservations.map((bundle) =>
    bundle.reservation?.public_code || bundle.reservation?.publicCode || bundle.publicCode
  ).filter(Boolean);
  const result = {
    reservationIds,
    publicCodes,
    omittedLines: plan.omitted.map((row) => row.line),
    selectedLines: plan.included.map((row) => row.line),
    counts: {
      reservations: reservationIds.length,
      experiences: plan.included.length,
      omitted: plan.omitted.length,
      passengers: plan.summary.passengers,
      historical: plan.summary.historical,
      pendingAssignment: plan.summary.pendingAssignment
    }
  };
  const nextStats = committedImportStats({ ...job, stats: { ...stats, fingerprint: currentFingerprint } }, result);
  nextStats.committedBy = actor.id;
  const saved = await client.query(
    `UPDATE ops.import_jobs SET status = 'committed', stats = $2::jsonb WHERE id = $1
     RETURNING id, source_kind, status, stats, created_at`,
    [id, JSON.stringify(nextStats)]
  );
  await client.query(
    `INSERT INTO ops.audit_log (actor_user_id, action, entity_type, entity_id, metadata)
     VALUES ($1, 'import_committed', 'import_job', $2, $3::jsonb)`,
    [actor.id, id, JSON.stringify(auditMetadata(result))]
  );
  return publicCommittedJob(saved.rows[0]);
}

export async function discardImportJob(client, actor, id) {
  const job = await loadJob(client, id);
  if (job.status === "committed") throw fail(409, "No se puede descartar una importación confirmada.");
  const stats = nonSensitiveImportStats(job);
  const { rows } = await client.query(
    `UPDATE ops.import_jobs SET status = 'failed', stats = $2::jsonb
     WHERE id = $1 AND status <> 'committed'
     RETURNING id, source_kind, status, stats, created_at`,
    [id, JSON.stringify(stats)]
  );
  return { ok: true, id, job: publicJob(rows[0] || { ...job, status: "failed", stats }) };
}

export async function listImportJobs(client) {
  await expireAbandonedImportJobs(client);
  const { rows } = await client.query(
    `SELECT id, source_kind, status, stats, created_at
     FROM ops.import_jobs
     WHERE source_kind IN ('csv', 'text')
     ORDER BY created_at DESC
     LIMIT 50`
  );
  return rows.map((row) => publicJob(row));
}
