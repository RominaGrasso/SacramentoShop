const { test, expect } = require("./fixtures");

const JOB = {
  id: "11111111-1111-4111-8111-111111111111",
  sourceKind: "csv",
  status: "previewed",
  headers: ["Nombre", "Experiencia", "Fecha"],
  mapping: { customerName: "Nombre", experience: "Experiencia", activityDate: "Fecha" },
  fields: [
    { key: "customerName", label: "Nombre del cliente" },
    { key: "experience", label: "Experiencia" },
    { key: "activityDate", label: "Fecha de actividad" }
  ],
  lookups: {
    catalog: [{ id: "a1", slug: "walking-tour", name: "Tour a pie" }],
    guides: [{ id: "g1", name: "Nela" }],
    channels: []
  },
  counts: { valid: 1, incomplete: 0, invalid: 0, total: 1, conflicts: 0 },
  rows: [{
    line: 2,
    status: "valid",
    record: {
      customerName: "Ana Ficticia",
      experienceRaw: "Walking Tour — Barrio Histórico",
      activityName: "Tour a pie",
      activitySlug: "walking-tour",
      activityDate: "2026-12-20",
      activityTime: "11:00",
      passengerCount: 2,
      language: "es",
      bookingStatus: "confirmed"
    },
    decision: { action: "include" },
    responsible: { source: "explicit", explicit: { name: "Nela" }, issues: [] }
  }],
  commit: { canCommit: true, blockers: [], summary: {} }
};

test.describe("Ops imports UI", () => {
  test("CSV mode hides confirmation text, shows a compact preview and opens Edit", async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin;
    await page.addInitScript(() => {
      window.SACRAMENTO_ADMIN_API_BASE = location.origin;
    });
    let savedBody = null;
    let patchCount = 0;
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname;
      if (!pathname.startsWith("/api/")) return route.continue();
      if (pathname === "/api/ops/auth/me") {
        return route.fulfill({ json: { user: { role: "admin", displayName: "Cuenta de prueba" } } });
      }
      if (pathname === "/api/ops/catalog/channels") {
        return route.fulfill({ json: { items: [{ code: "getyourguide", name: "GetYourGuide" }] } });
      }
      if (pathname === "/api/ops/imports" && request.method() === "POST") {
        return route.fulfill({ status: 201, json: { ok: true, job: JOB } });
      }
      if (pathname.startsWith("/api/ops/imports/")) {
        if (request.method() === "PATCH") {
          patchCount += 1;
          savedBody = request.postDataJSON();
          await new Promise((resolve) => setTimeout(resolve, 250));
          const passengers = savedBody?.overrides?.["2"]?.passengerCount;
          const job = {
            ...JOB,
            timings: { totalMs: 12 },
            rows: JOB.rows.map((row) => ({
              ...row,
              record: { ...row.record, passengerCount: passengers ? Number(passengers) : row.record.passengerCount }
            }))
          };
          return route.fulfill({ json: { ok: true, job } });
        }
        return route.fulfill({ json: { ok: true, job: JOB } });
      }
      return route.fulfill({ json: { ok: true, items: [] } });
    });

    await page.goto("/Home/admin.html");
    await page.locator('[data-ops-module="imports"]').click();
    await expect(page.locator("#view-ops-imports")).toBeVisible();
    await page.locator("#btn-ops-import-new").click();
    await expect(page.locator("#ops-import-text-label")).toBeHidden();
    await expect(page.locator("#ops-import-file-label")).toBeVisible();
    await page.setInputFiles("#ops-import-file", {
      name: "reservas.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Nombre,Experiencia,Fecha\nAna Ficticia,Walking Tour,2026-12-20\n")
    });
    await page.locator("#btn-ops-import-upload").click();
    await expect(page.locator("#ops-import-preview-wrap")).toBeVisible();
    await expect(page.locator("#ops-import-preview-wrap th", { hasText: "Actividad" })).toBeVisible();
    await expect(page.locator("#ops-import-preview-wrap th", { hasText: "Guía" })).toBeVisible();
    await expect(page.locator("#ops-import-preview-wrap th", { hasText: "Editar" })).toBeVisible();
    await expect(page.locator("#ops-import-preview-wrap th", { hasText: "Motivo" })).toBeVisible();
    await page.locator("[data-edit-line='2']").click();
    await expect(page.locator("#ops-import-edit")).toBeVisible();
    await expect(page.locator("#ops-import-edit h3")).toContainText("Editar fila 2");
    await expect(page.locator("#ops-import-edit label", { hasText: "Guía" })).toBeVisible();
    await expect(page.locator("#ops-import-edit label", { hasText: "Guía o proveedor" })).toHaveCount(0);
    await expect(page.locator('[data-edit="experience"]')).toHaveValue("Walking Tour — Barrio Histórico");
    await expect(page.locator("#ops-import-edit summary", { hasText: "Datos adicionales" })).toBeVisible();

    await page.locator("#btn-ops-import-save-edit").click();
    await expect(page.locator("#ops-import-message")).toHaveText("No se realizaron cambios.");
    await expect(page.locator("#ops-import-edit")).toBeHidden();
    expect(patchCount).toBe(0);
  });

  test("successful save closes the editor and keeps the confirmation outside the form", async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin;
    await page.addInitScript(() => {
      window.SACRAMENTO_ADMIN_API_BASE = location.origin;
    });
    let savedBody = null;
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname;
      if (!pathname.startsWith("/api/")) return route.continue();
      if (pathname === "/api/ops/auth/me") {
        return route.fulfill({ json: { user: { role: "admin", displayName: "Cuenta de prueba" } } });
      }
      if (pathname === "/api/ops/catalog/channels") {
        return route.fulfill({ json: { items: [{ code: "getyourguide", name: "GetYourGuide" }] } });
      }
      if (pathname === "/api/ops/imports" && request.method() === "POST") {
        return route.fulfill({ status: 201, json: { ok: true, job: JOB } });
      }
      if (pathname.startsWith("/api/ops/imports/")) {
        if (request.method() === "PATCH") {
          savedBody = request.postDataJSON();
          await new Promise((resolve) => setTimeout(resolve, 250));
          const passengers = savedBody?.overrides?.["2"]?.passengerCount;
          return route.fulfill({
            json: {
              ok: true,
              job: {
                ...JOB,
                timings: { totalMs: 12 },
                rows: JOB.rows.map((row) => ({
                  ...row,
                  record: { ...row.record, passengerCount: passengers ? Number(passengers) : row.record.passengerCount }
                }))
              }
            }
          });
        }
        return route.fulfill({ json: { ok: true, job: JOB } });
      }
      return route.fulfill({ json: { ok: true, items: [] } });
    });

    await page.goto("/Home/admin.html");
    await page.locator('[data-ops-module="imports"]').click();
    await page.locator("#btn-ops-import-new").click();
    await page.setInputFiles("#ops-import-file", {
      name: "reservas.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Nombre,Experiencia,Fecha\nAna Ficticia,Walking Tour,2026-12-20\n")
    });
    await page.locator("#btn-ops-import-upload").click();
    await page.locator("[data-edit-line='2']").click();
    await page.locator('[data-edit="passengerCount"]').fill("4");
    const save = page.locator("#btn-ops-import-save-edit");
    await save.click();
    await expect(save).toBeDisabled();
    await expect.poll(() => savedBody?.overrides?.["2"]?.passengerCount).toBe("4");
    await expect(page.locator("#ops-import-edit")).toBeHidden();
    await expect(page.locator("#ops-import-message")).toHaveText("Cambios guardados correctamente.");
    await expect(page.locator("#ops-import-counts")).toContainText("1 válidos");
    await expect(page.locator("#ops-import-preview-body")).toContainText("4");
  });
});
