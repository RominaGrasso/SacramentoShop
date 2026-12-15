const fs = require("node:fs");
const path = require("node:path");
const { devices } = require("@playwright/test");
const { test, expect } = require("./fixtures");

const OUT_DIR = path.join(__dirname, "..", "test-results", "guide-portal-responsive");
const WIDTHS = [320, 375, 390, 414, 430, 768, 1024, 1440];

function savePath(name) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  return path.join(OUT_DIR, name);
}

const SAMPLE_ITEMS = [
  {
    id: "act-city",
    requestedDate: "2026-12-15",
    localTime: "09:00",
    activityName: "City tour histórico por Colonia del Sacramento con traslado desde terminal",
    passengerCount: 12,
    language: "es",
    opsStatusLabel: "Confirmada",
    opsStatusColor: "#2878c8",
    startLocationKind: "meeting",
    meetingPoint: "Plaza de Armas, frente a la oficina de turismo",
    operationalNotes: [
      "Llevar radio, chalecos y lista impresa. El grupo llega en Buquebus y se reúne 15 minutos antes."
    ],
    reservations: [
      { reservationId: "res-1", itemId: "item-1", customerName: "Pasajero Uno", publicCode: "SAC-1001" },
      { reservationId: "res-2", itemId: "item-2", customerName: "Pasajero Dos", publicCode: "SAC-1002" }
    ]
  },
  {
    id: "act-wine",
    requestedDate: "2026-12-16",
    localTime: "14:30",
    activityName: "Bodegas del litoral con degustación y almuerzo",
    passengerCount: 4,
    language: "en",
    opsStatusLabel: "Pendiente de confirmación",
    opsStatusColor: "#e6a700",
    startLocationKind: "pickup",
    pickupPoint: "Terminal Buquebus — mostrador Sacramento Adventures",
    operationalNotes: ["Confirmar intolerancias alimentarias con operaciones antes de las 12:00."]
  }
];

function presentationFor(kind, width) {
  if (kind === "month") return { mode: "month", view: "calendar" };
  if (kind === "calendar") return { mode: "week", view: "calendar" };
  if (width <= 1023 || kind === "board" || kind === "rich") return { mode: "week", view: "board" };
  return { mode: "week", view: "calendar" };
}

async function openGuidePortal(page, { kind = "default", error = false } = {}) {
  const width = page.viewportSize()?.width || 1280;
  const presentation = presentationFor(kind, width);
  await page.goto("/Home/admin.html");
  await page.waitForFunction(() => window.SacramentoOpsSchedule);
  await page.evaluate(({ items, kind, error, presentation }) => {
    document.body.classList.add("is-guide-portal");
    document.getElementById("view-login").hidden = true;
    const gate = document.getElementById("view-ops-guide-gate");
    gate.hidden = false;
    document.getElementById("ops-notifications").hidden = false;
    const count = document.getElementById("ops-notifications-count");
    count.hidden = false;
    count.textContent = "2";
    document.getElementById("ops-notifications-list").innerHTML = `
      <li><button type="button">Asignación: City tour histórico por Colonia del Sacramento con traslado desde terminal — 15 dic 09:00</button></li>
      <li><button type="button">Cambio operativo: el punto de encuentro se mueve a Plaza de Armas</button></li>`;
    document.getElementById("ops-guide-hello").textContent = "¡Hola, Guía!";
    document.getElementById("guide-kpi-upcoming").textContent = error ? "—" : "2";
    document.getElementById("guide-kpi-completed").textContent = error ? "—" : "5";
    document.getElementById("guide-kpi-passengers").textContent = error ? "—" : "10";
    const message = document.getElementById("guide-agenda-message");
    const calendar = document.getElementById("guide-agenda-calendar");
    const schedule = window.SacramentoOpsSchedule;
    const date = items[0].requestedDate;
    document.getElementById("guide-agenda-date").value = date;
    document.querySelectorAll("[data-guide-agenda-mode]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.guideAgendaMode === presentation.mode));
    });
    document.querySelectorAll("[data-guide-agenda-view]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.guideAgendaView === presentation.view));
    });
    if (error) {
      calendar.innerHTML = "";
      message.dataset.kind = "error";
      message.textContent = "No autorizado.";
      document.getElementById("guide-agenda-date-label").textContent = "No se pudo cargar · America/Montevideo";
      return;
    }
    const range = schedule.period(date, presentation.mode);
    document.getElementById("guide-agenda-date-label").textContent = `${range.label} · America/Montevideo`;
    schedule.render(calendar, kind === "empty" ? [] : items, {
      range,
      mode: presentation.mode,
      view: presentation.view,
      showLocation: true,
      showOperational: true,
      onOpenActivity: () => {}
    });
    message.dataset.kind = kind === "empty" ? "empty" : "";
    message.textContent = kind === "empty"
      ? "No tenés actividades para este período con el estado seleccionado."
      : `${items.length} actividades`;
  }, { items: SAMPLE_ITEMS, kind, error, presentation });
}

async function pageOverflow(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    const clientWidth = root.clientWidth;
    const scrollWidth = Math.max(root.scrollWidth, body.scrollWidth);
    const offenders = [...document.querySelectorAll("body *")]
      .filter((node) => {
        if (node.closest(".ops-bell-panel, dialog, .guide-activity-dialog")) return false;
        const rect = node.getBoundingClientRect();
        if (rect.width <= clientWidth + 1) return false;
        const parent = node.parentElement;
        if (!parent) return true;
        const style = getComputedStyle(parent);
        return !(style.overflowX === "auto" || style.overflowX === "scroll");
      })
      .slice(0, 8)
      .map((node) => ({
        tag: node.tagName,
        className: String(node.className).slice(0, 80),
        width: Math.round(node.getBoundingClientRect().width)
      }));
    return { clientWidth, scrollWidth, offenders };
  });
}

async function undersizedTargets(page) {
  return page.evaluate(() => [...document.querySelectorAll(
    ".guide-portal-nav > button, .guide-portal-nav > span, .guide-agenda-controls .admin-btn, .ops-bell > button, #guide-agenda-date"
  )].filter((node) => {
    const rect = node.getBoundingClientRect();
    return rect.height < 44 - 0.5 || rect.width < 44 - 0.5;
  }).map((node) => ({
    name: node.getAttribute("aria-label") || node.id || node.textContent.trim().slice(0, 40),
    width: Math.round(node.getBoundingClientRect().width),
    height: Math.round(node.getBoundingClientRect().height)
  })));
}

test.describe("Guide portal responsive layout", () => {
  for (const width of WIDTHS) {
    test(`no page overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await openGuidePortal(page);
      const overflow = await pageOverflow(page);
      expect(overflow.offenders, JSON.stringify(overflow.offenders, null, 2)).toEqual([]);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
      await page.screenshot({
        path: savePath(`${test.info().project.name}-after-${width}.png`),
        fullPage: true
      });
    });
  }

  test("mobile default is week and board", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/api/ops/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/guide/me")) {
        await route.fulfill({ json: { user: { fullName: "Guía Demo" }, guide: { displayName: "Guía Demo" } } });
        return;
      }
      if (url.includes("/guide/activities")) {
        await route.fulfill({ json: { items: [], summary: { upcoming: 0, completed: 0, upcomingPassengers: 0 } } });
        return;
      }
      await route.fulfill({ json: {} });
    });
    await page.goto("/Home/admin.html");
    await page.evaluate(() => {
      document.getElementById("view-login").hidden = true;
      document.getElementById("view-ops-guide-gate").hidden = false;
      window.dispatchEvent(new CustomEvent("ops-auth-ready", { detail: { role: "guide" } }));
    });
    await expect(page.locator('[data-guide-agenda-mode="week"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-guide-agenda-view="board"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-guide-agenda-view="calendar"]')).toHaveAttribute("aria-pressed", "false");
  });

  test("mobile grid, weekday abbreviations, error vs empty", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGuidePortal(page, { kind: "month" });
    await expect(page.locator(".guide-portal-nav")).toHaveCSS("grid-template-columns", /.+ .+/);
    await expect(page.locator(".ops-weekday-abbr").first()).toBeVisible();
    await expect(page.locator(".ops-weekday-full").first()).toBeHidden();
    expect(await undersizedTargets(page)).toEqual([]);

    await openGuidePortal(page, { kind: "empty" });
    const empty = page.locator("#guide-agenda-message");
    await expect(empty).toHaveAttribute("data-kind", "empty");
    await expect(empty).toContainText("No tenés actividades");
    await page.screenshot({ path: savePath(`${test.info().project.name}-after-mobile-empty.png`), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await openGuidePortal(page, { error: true });
    const error = page.locator("#guide-agenda-message");
    await expect(error).toHaveAttribute("data-kind", "error");
    await expect(error).toContainText("No autorizado");
    await expect(page.locator("#guide-agenda-calendar")).toBeEmpty();
    await expect(page.locator("#guide-agenda-message")).not.toContainText("No tenés actividades");
    await page.screenshot({ path: savePath(`${test.info().project.name}-after-mobile-error.png`), fullPage: true });
  });

  test("long names, reservations, notes and notifications do not overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openGuidePortal(page, { kind: "rich" });
    await expect(page.locator(".ops-kanban")).toBeVisible();
    await expect(page.getByText("2 reservas")).toBeVisible();
    await expect(page.getByText("Llevar radio")).toBeVisible();
    const overflow = await pageOverflow(page);
    expect(overflow.offenders, JSON.stringify(overflow.offenders, null, 2)).toEqual([]);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    await page.screenshot({ path: savePath(`${test.info().project.name}-after-mobile-board-rich.png`), fullPage: true });

    await openGuidePortal(page, { kind: "month" });
    const monthOverflow = await pageOverflow(page);
    expect(monthOverflow.offenders, JSON.stringify(monthOverflow.offenders, null, 2)).toEqual([]);
    expect(monthOverflow.scrollWidth).toBeLessThanOrEqual(monthOverflow.clientWidth + 1);
  });

  test("desktop default is week and calendar", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/ops/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/guide/me")) {
        await route.fulfill({ json: { user: { fullName: "Guía Demo" }, guide: { displayName: "Guía Demo" } } });
        return;
      }
      if (url.includes("/guide/activities")) {
        await route.fulfill({ json: { items: [], summary: { upcoming: 0, completed: 0, upcomingPassengers: 0 } } });
        return;
      }
      await route.fulfill({ json: {} });
    });
    await page.goto("/Home/admin.html");
    await page.evaluate(() => {
      document.getElementById("view-login").hidden = true;
      document.getElementById("view-ops-guide-gate").hidden = false;
      window.dispatchEvent(new CustomEvent("ops-auth-ready", { detail: { role: "guide" } }));
    });
    await expect(page.locator('[data-guide-agenda-mode="week"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-guide-agenda-view="calendar"]')).toHaveAttribute("aria-pressed", "true");
  });

  test("desktop portal keeps aligned controls and Admin calendar min-width", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openGuidePortal(page, { kind: "month" });
    await expect(page.locator(".ops-weekday-full").first()).toBeVisible();
    await expect(page.locator('[data-guide-agenda-view="calendar"]')).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: savePath(`${test.info().project.name}-after-desktop-1440.png`), fullPage: true });

    await page.evaluate(() => {
      document.body.classList.remove("is-guide-portal");
      document.getElementById("view-ops-guide-gate").hidden = true;
      document.getElementById("view-login").hidden = true;
      const agenda = document.getElementById("view-ops-agenda");
      if (agenda) agenda.hidden = false;
    });
    const minWidth = await page.evaluate(() => {
      const table = document.createElement("table");
      table.className = "ops-calendar";
      document.body.append(table);
      const value = getComputedStyle(table).minWidth;
      table.remove();
      return value;
    });
    expect(minWidth).toBe("700px");
  });
});

function deviceViewport(name) {
  const device = devices[name];
  return {
    viewport: device.viewport,
    userAgent: device.userAgent,
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    deviceScaleFactor: device.deviceScaleFactor
  };
}

test.describe("Guide portal iPhone", () => {
  test.use(deviceViewport("iPhone 13"));

  test("Safari iOS viewport fits width", async ({ page }) => {
    await openGuidePortal(page);
    const overflow = await pageOverflow(page);
    expect(overflow.offenders).toEqual([]);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    expect(await undersizedTargets(page)).toEqual([]);
    await page.screenshot({ path: savePath(`${test.info().project.name}-after-iphone-13.png`), fullPage: true });
  });
});

test.describe("Guide portal Pixel 5", () => {
  test.use(deviceViewport("Pixel 5"));

  test("Chrome Android viewport fits width", async ({ page }) => {
    await openGuidePortal(page);
    const overflow = await pageOverflow(page);
    expect(overflow.offenders).toEqual([]);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    await page.screenshot({ path: savePath(`${test.info().project.name}-after-pixel-5.png`), fullPage: true });
  });
});
