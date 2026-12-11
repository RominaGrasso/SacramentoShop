const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");

function loadBackendEnv() {
  const file = path.join(__dirname, "../backend/.env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx < 1) continue;
    const key = trimmed.slice(0, idx);
    let value = trimmed.slice(idx + 1);
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null) process.env[key] = value;
  }
}

loadBackendEnv();

async function loginAdmin(page) {
  const email = process.env.OPS_BOOTSTRAP_EMAIL;
  const password = process.env.OPS_BOOTSTRAP_PASSWORD;
  test.skip(!email || !password, "OPS_BOOTSTRAP_EMAIL and OPS_BOOTSTRAP_PASSWORD required");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/Home/admin.html");
  if (await page.locator("#view-login").isVisible()) {
    await page.locator("#login-user").fill(email);
    await page.locator("#login-pass").fill(password);
    await page.locator("#btn-login").click();
  }
  await expect(page.locator("#ops-module-nav")).toBeVisible();
  await page.locator('[data-ops-module="reservations"]').click();
  await expect(page.locator("#view-ops-reservations")).toBeVisible();
  await expect.poll(async () => page.locator("#res-channel option").count(), { timeout: 15_000 }).toBeGreaterThan(1);
  await expect.poll(async () => page.locator("#res-activity option").count(), { timeout: 15_000 }).toBeGreaterThan(1);
}

test.describe("Ops reservations UI", () => {
  test.describe.configure({ mode: "serial" });

  test("chrome has no site link or unused modules", async ({ page }) => {
    await loginAdmin(page);
    await expect(page.getByText("Volver al sitio")).toHaveCount(0);
    await expect(page.locator('[data-ops-module="imports"]')).toHaveCount(0);
    await expect(page.locator('[data-ops-module="profitability"]')).toHaveCount(0);
    await expect(page.locator('[data-ops-module="dashboard"]')).toBeVisible();
    await expect(page.locator('[data-ops-module="settings"]')).toBeVisible();
  });

  test("Nueva reserva is compact and omits retired fields", async ({ page }) => {
    await loginAdmin(page);
    await page.locator("#btn-res-new").click();
    await expect(page.locator("#res-editor")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Datos del cliente" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Experiencia" })).toBeVisible();
    await expect(page.getByText("Pago de la reserva")).toBeVisible();
    await expect(page.getByText("Canal de venta")).toBeVisible();
    await expect(page.locator("#res-f-channel option", { hasText: "Web propia" })).toHaveCount(1);
    await expect(page.locator("#res-f-channel option", { hasText: "Viator" })).toHaveCount(1);
    await expect(page.locator("#res-f-channel option", { hasText: "Civitatis" })).toHaveCount(1);
    await expect(page.locator("#res-f-channel option", { hasText: "Agencia" })).toHaveCount(0);
    await expect(page.getByText("Código externo")).toHaveCount(0);
    await expect(page.getByText("Horario tentativo")).toHaveCount(0);
    await expect(page.getByText("Observaciones generales")).toHaveCount(0);
    await expect(page.getByText("Vincular salida")).toHaveCount(0);
    await expect(page.getByText("Importe que debe cobrar el guía")).toHaveCount(0);
    await expect(page.locator("#res-pay-paid")).toBeVisible();
    await expect(page.locator("#res-pay-payee")).toBeVisible();
    await expect(page.locator(".js-start-pickup")).toBeVisible();
    await expect(page.locator(".js-start-meet")).toBeVisible();
    await expect(page.locator(".js-pick")).toBeHidden();
    await expect(page.locator(".js-date")).toBeVisible();
    await expect(page.locator(".js-time")).toBeVisible();
    await expect(page.getByText("Responsable", { exact: true }).first()).toBeVisible();
    await expect(page.locator("#res-pay-payee option", { hasText: "Por definir" })).toHaveCount(1);
  });

  test("invalid money shows field error and keeps entered values", async ({ page }) => {
    await loginAdmin(page);
    await page.locator("#btn-res-new").click();
    await page.locator("#res-c-first").fill("Validación");
    await page.locator("#res-items .js-unit").evaluate((node) => {
      node.type = "text";
      node.value = "no";
    });
    await page.locator("#btn-res-save").click();
    await expect(page.locator("#res-form-banner")).toContainText("Revisá los campos marcados");
    await expect(page.getByText("Importe inválido. Usá números, no texto.")).toBeVisible();
    await expect(page.locator("#res-c-first")).toHaveValue("Validación");
  });

  test("City Tour golf cart saves, lists by customer, persists, updates guide and payment", async ({ page }) => {
    test.setTimeout(60_000);
    await loginAdmin(page);
    await page.locator("#btn-res-new").click();
    const stamp = Date.now().toString(36);
    const last = `Golf ${stamp}`;
    await page.locator("#res-f-channel").selectOption({ label: "Web propia" });
    await page.locator("#res-c-first").fill("UAT");
    await page.locator("#res-c-last").fill(last);
    await expect.poll(async () => page.locator("#res-items .js-act option").count(), { timeout: 15_000 }).toBeGreaterThan(0);
    await page.locator("#res-items .js-act").selectOption({ label: "City Tour privado en carrito de golf" });
    await page.locator("#res-items .js-lang").selectOption("en");
    await page.locator("#res-items .js-adults").fill("3");
    await page.locator("#res-items .js-date").fill("2026-12-20");
    await page.locator("#res-items .js-time").fill("10:00");
    await page.locator("#res-items .js-price-kind").selectOption("fixed");
    await page.locator("#res-items .js-unit").fill("160");
    await page.locator("#res-items .js-start-pickup").check();
    await page.locator("#res-items .js-pick").fill("Puerto");
    await expect.poll(async () => page.locator("#res-items .js-guide option").count()).toBeGreaterThan(2);
    const guideValue = await page.locator("#res-items .js-guide option").evaluateAll((opts) =>
      opts.map((o) => o.value).find((v) => v && v !== "pending" && v !== "none" && !String(v).startsWith("provider"))
    );
    await page.locator("#res-items .js-guide").selectOption(guideValue);
    await page.locator("#res-pay-paid").selectOption("no");
    await page.locator("#res-pay-payee").selectOption({ label: "Guía asignado" });
    await page.locator("#btn-res-add-item").click();
    await expect(page.locator("#res-items .res-item-card")).toHaveCount(2);
    await page.locator("#res-items .js-remove-item").last().click();
    await expect(page.locator("#res-items .res-item-card")).toHaveCount(1);
    await page.locator("#btn-res-save").click();

    await expect(page.locator("#res-form-banner")).toContainText("Reserva guardada.", { timeout: 20_000 });
    await page.locator("#btn-res-close").click();
    await page.locator("#res-search").fill(last);
    await page.locator("#btn-res-search").click();
    await expect(page.locator("#res-tbody .js-open")).toHaveCount(1);
    await expect(page.locator("#res-tbody")).toContainText(last);
    await expect(page.locator("#res-tbody")).not.toContainText(/SA-\d{2}-\d{5}/);
    await page.locator("#res-tbody .js-open").click();
    await expect(page.locator("#res-detail-modal")).toBeVisible();
    await page.locator("#btn-res-modal-edit").click();
    await expect(page.locator("#res-c-last")).toHaveValue(last);
    await expect(page.locator("#res-items .js-adults")).toHaveValue("3");
    await expect(page.locator("#res-items .js-lang")).toHaveValue("en");
    await expect(page.locator("#res-items .js-unit")).toHaveValue("160.00");
    await expect(page.locator("#res-items .js-pick")).toHaveValue("Puerto");
    await expect(page.locator("#res-items .js-guide")).toHaveValue(guideValue);
    await expect(page.locator("#res-pay-paid")).toHaveValue("no");
    await expect(page.locator("#res-pay-payee")).toHaveValue(`guide:${guideValue}`);
    await expect(page.locator("#res-items .js-date")).toHaveValue("2026-12-20");
    await expect(page.locator("#res-items .js-time")).toHaveValue("10:00");

    const otherGuide = await page.locator("#res-items .js-guide option").evaluateAll(
      (opts, current) =>
        opts.map((o) => o.value).find((v) => v && v !== current && v !== "pending" && v !== "none" && !String(v).startsWith("provider")),
      guideValue
    );
    await page.locator("#res-items .js-guide").selectOption(otherGuide);
    await page.locator("#res-pay-paid").selectOption("yes");
    await page.locator("#btn-res-save").click();
    await expect(page.locator("#res-modal-banner")).toContainText(/guardad/i, { timeout: 20_000 });
    await expect(page.locator("#res-items .js-guide")).toHaveValue(otherGuide);
    await expect(page.locator("#res-pay-paid")).toHaveValue("yes");
    await expect(page.locator("#res-pay-who-wrap")).toBeHidden();
  });
});
