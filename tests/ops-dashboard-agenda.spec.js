const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./fixtures");

const envPath = path.join(__dirname, "../backend/.env");
if (fs.existsSync(envPath)) process.loadEnvFile(envPath);

async function loginLocalAdmin(page, baseURL) {
  const { OPS_BOOTSTRAP_EMAIL: email, OPS_BOOTSTRAP_PASSWORD: password } = process.env;
  test.skip(!email || !password || new URL(baseURL).hostname !== "127.0.0.1", "Requires local Admin and development account");
  await page.goto("/Home/admin.html");
  await page.locator("#login-user").fill(email);
  await page.locator("#login-pass").fill(password);
  const login = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/ops/auth/login",
    { timeout: 35_000 }
  );
  await page.locator("#btn-login").click();
  expect((await login).status()).toBe(200);
}

test("Dashboard is the landing page and Agenda opens the same editable reservation", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await loginLocalAdmin(page, baseURL);
  const dashboard = page.locator("#view-ops-dashboard");
  const modules = page.getByRole("navigation", { name: "Módulos del admin" });
  await expect(dashboard).toBeVisible({ timeout: 15_000 });
  await expect(modules.getByRole("button", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  await expect(dashboard.getByRole("heading", { name: /^¡Hola, .+!$/ })).toBeVisible();
  await expect(dashboard.locator("#ops-dashboard-date")).toContainText("America/Montevideo");
  await expect(dashboard.locator(".ops-kpi-card")).toHaveCount(4);
  await expect(dashboard.getByRole("heading", { name: "Mañana" })).toBeVisible({ timeout: 15_000 });

  const fixture = await page.evaluate(async () => {
    const api = window.SacramentoOpsAdmin;
    const base = new URL(api.getApiBase(), location.href);
    if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("Expected local development API");
    const get = async (endpoint) => {
      const response = await fetch(new URL(endpoint, base), { credentials: "include" });
      if (!response.ok) throw new Error(`GET failed: ${response.status}`);
      return response.json();
    };
    const { today } = await get("/api/ops/catalog/board");
    const { items } = await get("/api/ops/catalog/activities");
    const response = await fetch(new URL("/api/ops/reservations", base), {
      method: "POST",
      credentials: "include",
      headers: api.apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        channelCode: "web",
        items: [{ activityId: items[0].id, requestedDate: today, adultCount: 2, language: "es" }]
      })
    });
    if (!response.ok) throw new Error(`Setup failed: ${response.status}`);
    const { reservation } = await response.json();
    return { today, id: reservation.id };
  });

  try {
    const activity = (panel) => panel.locator(`button[data-reservation-id="${fixture.id}"]`);
    const modal = page.getByRole("dialog");
    await modules.getByRole("button", { name: "Dashboard" }).click();
    await expect(activity(dashboard).locator("..").locator("..")).toContainText("Sin horario");
    await activity(dashboard).click();
    await expect(modal).toBeVisible();
    await modal.getByRole("button", { name: "Cerrar", exact: true }).click();

    await modules.getByRole("button", { name: "Agenda" }).click();
    await page.getByRole("button", { name: "Día", exact: true }).click();
    const date = page.getByLabel("Fecha de la agenda");
    await expect(date).toHaveValue(fixture.today);
    await page.getByRole("button", { name: "Día siguiente" }).click();
    await expect(date).not.toHaveValue(fixture.today);
    await page.getByRole("button", { name: "Hoy", exact: true }).click();
    await expect(date).toHaveValue(fixture.today);
    await activity(page.locator("#view-ops-agenda")).click();
    await expect(modal).toBeVisible();
    await modal.getByRole("button", { name: "Editar reserva" }).click();
    await expect(modal.getByRole("button", { name: "Guardar cambios" })).toBeVisible();
    await expect(page.locator("#view-ops-reservations")).toBeHidden();
  } finally {
    await page.evaluate(async (id) => {
      const api = window.SacramentoOpsAdmin;
      const response = await fetch(`${api.getApiBase()}/api/ops/reservations/${id}/cancel`, {
        method: "POST",
        credentials: "include",
        headers: api.apiHeaders({ "Content-Type": "application/json" }),
        body: "{}"
      });
      if (!response.ok) throw new Error(`Cleanup failed: ${response.status}`);
    }, fixture.id);
  }
});

test("Agenda calendar switches periods, filters activities and reuses reservation actions", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  await loginLocalAdmin(page, baseURL);
  const agenda = page.locator("#view-ops-agenda");
  const calendar = agenda.getByRole("region", { name: "Calendario de actividades" });
  const date = agenda.getByLabel("Fecha de la agenda");
  const created = [];
  const request = (endpoint, body) => page.evaluate(async ({ endpoint, body }) => {
    const api = window.SacramentoOpsAdmin;
    const base = new URL(api.getApiBase(), location.href);
    if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("Expected local development API");
    const response = await fetch(new URL(endpoint, base), {
      credentials: "include",
      method: body === undefined ? "GET" : "POST",
      headers: api.apiHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${endpoint}: ${response.status}`);
    return response.json();
  }, { endpoint, body });

  try {
    const { items: catalog } = await request("/api/ops/catalog/activities");
    async function reserve(activity, item) {
      const { reservation } = await request("/api/ops/reservations", {
        channelCode: "web",
        items: [{ activityId: activity.id, language: "es", adultCount: 1, ...item }]
      });
      created.push(reservation.id);
      return `[data-reservation-id="${reservation.id}"]`;
    }
    const january = await reserve(catalog[0], {
      requestedStart: "2030-01-31T12:15:00-03:00",
      guideAssignment: "none",
      opsStatus: "confirmed"
    });
    const february = await reserve(catalog[1], { requestedDate: "2030-02-02" });

    await page.getByRole("button", { name: "Agenda", exact: true }).click();
    await expect(agenda.getByRole("button", { name: "Semana", exact: true })).toHaveAttribute("aria-pressed", "true");
    await date.fill("2030-01-31");
    await expect(calendar.getByRole("columnheader")).toHaveText(["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"]);
    await expect(calendar.locator("tbody tr")).toHaveCount(1);
    const janDay = calendar.locator('[data-agenda-day="2030-01-31"]');
    const janCard = janDay.locator(".ops-calendar-item").filter({ has: page.locator(january) });
    await expect(janCard).toContainText("12:15", { timeout: 15_000 });
    await expect(janCard).toContainText("Confirmada");
    await expect(janCard).toHaveCSS("background-color", "rgb(102, 166, 230)");
    await expect(calendar.locator('[data-agenda-day="2030-02-02"]').locator(february)).toBeVisible();

    for (const [id, label] of [
      ["ops-agenda-responsible", "No requiere responsable"],
      ["ops-agenda-experience", catalog[0].name],
      ["ops-agenda-status", "Confirmada"]
    ]) {
      const filter = agenda.locator(`#${id}`);
      await filter.selectOption({ label });
      await expect(calendar.locator(january)).toBeVisible();
      await expect(calendar.locator(february)).toHaveCount(0);
      await filter.selectOption("");
      await expect(calendar.locator(february)).toBeVisible();
    }

    await agenda.getByRole("button", { name: "Semana siguiente" }).click();
    await expect(date).toHaveValue("2030-02-07");
    await agenda.getByRole("button", { name: "Semana anterior" }).click();
    await expect(date).toHaveValue("2030-01-31");
    await agenda.getByRole("button", { name: "Mes", exact: true }).click();
    await expect(calendar.locator("tbody tr")).toHaveCount(5);
    await expect(calendar.locator("[data-agenda-day]")).toHaveCount(31);
    await expect(calendar.locator(january)).toBeVisible({ timeout: 15_000 });
    await expect(calendar.locator(february)).toHaveCount(0);
    await agenda.getByRole("button", { name: "Mes siguiente" }).click();
    await expect(date).toHaveValue("2030-02-28");
    await expect(calendar.locator("[data-agenda-day]")).toHaveCount(28);
    await expect(calendar.locator(february)).toBeVisible({ timeout: 15_000 });
    await calendar.locator(february).click();
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await expect(modal.getByRole("button", { name: "Editar reserva" })).toBeVisible();
    await modal.getByRole("button", { name: "Cerrar", exact: true }).click();

    await agenda.getByRole("button", { name: "Día", exact: true }).click();
    await date.fill("2030-02-02");
    await expect(calendar).toBeHidden();
    const table = agenda.locator("#ops-agenda-daily");
    await expect(table.locator(february)).toBeVisible({ timeout: 15_000 });
    await expect(table.locator("tbody")).toContainText("Sin horario");
    await agenda.getByRole("button", { name: "Día anterior" }).click();
    await expect(date).toHaveValue("2030-02-01");
    await agenda.getByRole("button", { name: "Nueva reserva" }).click();
    await expect(page.locator("#view-ops-reservations #res-editor")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#res-editor #res-form")).toBeVisible();
    await expect(page.locator("#res-editor #res-c-first")).toHaveValue("");
  } finally {
    await Promise.all(created.map((id) => request(`/api/ops/reservations/${id}/cancel`, {})));
  }
});
