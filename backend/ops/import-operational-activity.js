import { createHash } from "node:crypto";
import { foldMatchText } from "./import-match.js";

export function operationalSlug(name) {
  const base = (foldMatchText(name) || "actividad").replace(/\s+/g, "-").slice(0, 48);
  const hash = createHash("sha1").update(foldMatchText(name) || name || "").digest("hex").slice(0, 8);
  return `ops-${base}-${hash}`;
}

export function findOperationalActivity(catalog, name) {
  const needle = foldMatchText(name);
  if (!needle) return undefined;
  const exact = (catalog || []).filter((item) => foldMatchText(item.name) === needle);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    const operational = exact.filter((item) => item.is_public_catalog === false);
    if (operational.length === 1) return operational[0];
    const published = exact.filter((item) => item.is_public_catalog === true);
    if (published.length === 1) return published[0];
    return exact[0];
  }
  const slug = operationalSlug(name);
  return (catalog || []).find((item) => item.slug === slug);
}

export function originalImportPayload(record = {}, mapped = {}) {
  const text = (value) => {
    if (value == null || value === "") return undefined;
    return String(value);
  };
  return {
    experience: text(record.experienceRaw || mapped.experience || record.activityName),
    assignee: text(record.assigneeRaw || mapped.assignee),
    provider: text(record.providerRaw),
    amount: text(mapped.amount || record.amountRaw || record.amount),
    amountGross: text(mapped.amountGross || record.amountGrossRaw || record.amountGross),
    amountNet: text(mapped.amountNet || record.amountNetRaw || record.amountNet),
    commission: text(mapped.commission || record.commissionRaw || record.commission),
    currency: text(mapped.currency || record.currencyRaw || record.currency),
    purchaseDate: text(record.purchaseDate || mapped.purchaseDate),
    notes: text(record.notes || mapped.notes),
    activityDate: text(record.activityDate || mapped.activityDate),
    activityTime: text(record.activityTime || mapped.activityTime),
    activityEndTime: text(record.activityEndTime || mapped.activityEndTime),
    durationMinutes: text(mapped.durationMinutes ?? record.durationMinutes),
    language: text(record.languageRaw || mapped.language || record.language),
    passengerCount: text(mapped.passengerCount ?? record.passengerCount),
    cells: mapped._cells && typeof mapped._cells === "object" ? mapped._cells : undefined
  };
}

export async function resolveOperationalActivity(client, record, catalog = []) {
  const name = String(record.experienceRaw || record.activityName || "").trim();
  if (record.activityId) {
    const { rows } = await client.query(
      `SELECT id, name, slug, is_public_catalog FROM ops.activities WHERE id::text = $1 LIMIT 1`,
      [String(record.activityId)]
    );
    if (rows[0]) return { ...rows[0], created: false };
  }
  if (!name) {
    throw Object.assign(new Error("Falta el nombre de la actividad."), { statusCode: 400 });
  }
  let list = catalog;
  if (!list.length) {
    const loaded = await client.query(
      `SELECT id, slug, name, is_public_catalog, operation_kind, default_duration_minutes
       FROM ops.activities WHERE is_active = true ORDER BY created_at, name`
    );
    list = loaded.rows;
  }
  const existing = findOperationalActivity(list, name);
  if (existing) return { ...existing, created: false };
  const slug = operationalSlug(name);
  const inserted = await client.query(
    `INSERT INTO ops.activities (slug, name, operation_kind, is_active, is_public_catalog)
     VALUES ($1, $2, 'regular', true, false)
     ON CONFLICT (slug) DO UPDATE SET is_active = true
     RETURNING id, slug, name, is_public_catalog, operation_kind, default_duration_minutes`,
    [slug, name]
  );
  return { ...inserted.rows[0], created: true };
}
