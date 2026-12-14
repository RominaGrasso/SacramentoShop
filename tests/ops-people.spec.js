const { test, expect } = require("@playwright/test");

const ACTIVITY = { id: "00000000-0000-4000-8000-000000000001", name: "Experiencia de prueba" };
const GUIDE_ID = "00000000-0000-4000-8000-000000000002";
const PROVIDER_ID = "00000000-0000-4000-8000-000000000003";
const LOGO = { name: "Logo de prueba", path: "/Assets/images/favicon.png" };
const OTHER = { id: "00000000-0000-4000-8000-000000000004", name: "Bicicleta" };

async function openAdmin(page, baseURL, role, { assigned = false, compatible = false } = {}) {
  const writes = [];
  const calls = [];
  const reservationWrites = [];
  const compatibilityRequests = [];
  let reservation = {
    id: "reservation-a", version: 1, channelId: "web", channelName: "Web", bookingStatus: "confirmed",
    paymentOpsStatus: "unpaid", currency: "USD", customer: { firstName: "Cliente UAT" },
    items: [{ id: "item-a", activityId: ACTIVITY.id, activityName: ACTIVITY.name, language: "es",
      requestedDate: "2027-01-05", requestedTime: "10:00", adultCount: 2, childCount: 0,
      opsStatus: "confirmed", opsStatusLabel: "Confirmada", pricingKind: "per_person", unitAmount: "9.50"
    }]
  };
  const items = {
    guides: [{ id: GUIDE_ID, firstName: "Guía", lastName: "Ficción", isActive: true, languages: ["es"], portalStatus: "pending" }],
    providers: assigned ? [{ id: PROVIDER_ID, name: "Proveedor UAT", isActive: true, phone: "+598 99 123 456",
      address: "Calle 123", internalNotes: "Acuerdo interno" }] : []
  };
  await page.addInitScript(() => {
    window.SACRAMENTO_ADMIN_API_BASE = location.origin;
    window.SACRAMENTO_PAYMENTS_API_BASE = location.origin;
    window.peopleChanges = [];
    window.addEventListener("ops-people-changed", (event) => window.peopleChanges.push(event.detail));
  });
  const origin = new URL(baseURL).origin;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/")) return route.continue();
    calls.push(pathname);
    if (pathname === "/api/ops/auth/me") return route.fulfill({ json: { user: { role, displayName: "Cuenta de prueba" } } });
    if (pathname === "/api/ops/catalog/activities") return route.fulfill({ json: { items: [ACTIVITY, OTHER] } });
    if (pathname === "/api/ops/catalog/channels") return route.fulfill({ json: { items: [{ id: "web", name: "Web" }] } });
    if (pathname === "/api/ops/people/logos") return route.fulfill({ json: { items: [LOGO] } });
    if (pathname.endsWith("/activities") && pathname.startsWith("/api/ops/people/")) {
      const date = url.searchParams.get("from") || "2027-01-05";
      return route.fulfill({ json: {
        summary: { upcoming: 1, completed: 0, upcomingPassengers: 5, pendingReview: 0 },
        items: url.searchParams.get("status") === "completed" ? [] : [{
          id: "dep-a", date, requestedDate: date, time: "10:00", localTime: "10:00",
          activityName: ACTIVITY.name, passengerCount: 5, channelLabel: "Web · GetYourGuide",
          language: "es", opsStatus: "confirmed", opsStatusLabel: "Confirmada", opsStatusColor: { hex: "#dceaf8" }, reservations: [
            { reservationId: "reservation-a", itemId: "item-a", publicCode: "SA-1001" },
            { reservationId: "reservation-b", itemId: "item-b", publicCode: "SA-1002" }
          ]
        }]
      } });
    }
    if (pathname === "/api/ops/reservations/compatible-departures") {
      compatibilityRequests.push(request.postDataJSON());
      const candidate = request.postDataJSON().items[0];
      return route.fulfill({ json: { matches: compatible ? [{ itemIndex: 0, candidates: [{
        departureId: "departure-compatible", activityName: ACTIVITY.name,
        startsAt: `${candidate.requestedDate}T${candidate.requestedTime}:00-03:00`,
        language: candidate.language, responsibleName: "Adrián",
        currentPassengers: 2, newPassengers: 3, totalPassengers: 5, warnings: []
      }] }] : [] } });
    }
    if (pathname === "/api/ops/reservations" && request.method() === "POST") {
      const body = request.postDataJSON();
      reservationWrites.push(body);
      reservation = {
        ...reservation, id: "reservation-new", version: 1, channelId: body.channelId,
        customer: body.customer, items: body.items.map((item, index) => ({
          ...item, id: `item-new-${index}`, activityName: ACTIVITY.name,
          opsStatus: "pending_confirmation", opsStatusLabel: "Pendiente"
        }))
      };
      return route.fulfill({ status: 201, json: { reservation } });
    }
    if (pathname === "/api/ops/reservations/reservation-a") {
      if (request.method() === "PATCH") {
        const change = request.postDataJSON();
        reservationWrites.push(change);
        reservation = { ...reservation, customer: change.customer };
      }
      return route.fulfill({ json: { reservation } });
    }
    const match = /^\/api\/ops\/people\/(guides|providers)(?:\/([^/]+))?$/.exec(pathname);
    if (!match) return route.fulfill({ json: { items: [] } });
    const [, kind, id] = match;
    const existing = items[kind].find((item) => item.id === id);
    if (request.method() === "GET") return route.fulfill({ json: id ? { item: existing } : { items: items[kind] } });
    const body = request.postDataJSON();
    writes.push({ kind, method: request.method(), body });
    if (existing?.isActive && body.isActive === false && !body.confirmDeactivate) {
      return route.fulfill({ status: 409, json: { code: "CONFIRM_DEACTIVATION", futureCount: 2, error: "Confirmá la baja." } });
    }
    const { confirmDeactivate, logoUpload, ...changes } = body;
    if (logoUpload) Object.assign(changes, { hasUploadedLogo: true, logoPath: null });
    else if (Object.hasOwn(changes, "logoPath")) changes.hasUploadedLogo = false;
    const item = { id: id || (kind === "providers" ? PROVIDER_ID : GUIDE_ID), ...existing, ...changes };
    if (kind === "guides" && item.isActive === false) item.portalStatus = "inactive";
    items[kind] = [...items[kind].filter((row) => row.id !== item.id), item];
    return route.fulfill({ json: { item } });
  });
  await page.goto("/Home/admin.html");
  await expect(page.getByRole("navigation", { name: "Módulos del admin" })).toBeVisible();
  return { writes, calls, reservationWrites, compatibilityRequests };
}

test("guías: búsqueda, edición, hora local, descarte y baja confirmada", async ({ page, baseURL }) => {
  const { writes } = await openAdmin(page, baseURL, "operations");
  await page.getByRole("button", { name: "Guías", exact: true }).click();
  const panel = page.getByRole("region", { name: "Guías", exact: true });
  await panel.getByLabel("Buscar por nombre").fill("ficcion guia");
  await panel.getByRole("button", { name: "Ver ficha: Guía Ficción" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal.getByText("Invitación pendiente")).toBeVisible();
  await expect(modal.getByRole("textbox")).toHaveCount(0);
  await modal.getByRole("button", { name: "Editar ficha" }).click();
  await modal.getByLabel("Lunes").check();
  await page.keyboard.press("Escape");
  await expect(modal.getByText("Hay cambios sin guardar.", { exact: false })).toBeVisible();
  await modal.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(modal).not.toBeVisible();
  expect(writes).toEqual([]);

  await panel.getByRole("button", { name: "Ver ficha: Guía Ficción" }).click();
  await modal.getByRole("button", { name: "Editar ficha" }).click();
  await modal.getByLabel("Inglés", { exact: true }).check();
  await modal.getByLabel(ACTIVITY.name).check();
  await modal.getByRole("button", { name: "Agregar período" }).click();
  await modal.getByRole("tabpanel", { name: "Información general" }).getByLabel("Desde").fill("2027-01-02T09:00");
  await modal.getByRole("tabpanel", { name: "Información general" }).getByLabel("Hasta").fill("2027-01-02T12:30");
  await modal.getByRole("button", { name: "Agregar tarifa" }).click();
  await modal.getByRole("combobox", { name: "Experiencia", exact: true }).selectOption(ACTIVITY.id);
  await modal.getByRole("spinbutton", { name: "Importe" }).fill("12.50");
  await modal.getByLabel("Modalidad").selectOption("activity");
  await modal.getByLabel("Activo", { exact: true }).uncheck();
  await modal.getByRole("button", { name: "Guardar" }).click();
  await expect(modal.getByText("Hay 2 asignaciones futuras asociadas.", { exact: false })).toBeVisible();
  expect(writes).toEqual([{ kind: "guides", method: "PATCH", body: {
    activityIds: [ACTIVITY.id], isActive: false, languages: ["es", "en"],
    rates: [{ activityId: ACTIVITY.id, amount: 12.5, currency: "USD", unit: "activity" }],
    unavailability: [{ startsAt: "2027-01-02T12:00:00.000Z", endsAt: "2027-01-02T15:30:00.000Z" }]
  } }]);
  await modal.getByRole("button", { name: "Seguir editando" }).click();
  await expect(modal.getByRole("spinbutton", { name: "Importe" })).toHaveValue("12.50");
  expect(writes).toHaveLength(1);
  await modal.getByRole("button", { name: "Guardar" }).click();
  await modal.getByRole("button", { name: "Confirmar desactivación" }).click();
  await expect(modal.getByText("Inactivo", { exact: true })).toHaveCount(2);
  expect(writes[2].body).toEqual({ ...writes[0].body, confirmDeactivate: true });
  expect(await page.evaluate(() => window.peopleChanges)).toEqual([{ kind: "guides", id: GUIDE_ID }]);
  await modal.getByRole("button", { name: "Cerrar" }).click();
  await panel.getByLabel("Estado").selectOption("inactive");
  const updatedRow = panel.getByRole("row").filter({ has: page.getByRole("button", { name: "Ver ficha: Guía Ficción" }) });
  await expect(updatedRow.getByRole("cell", { name: "Español, Inglés" })).toBeVisible();
  await expect(updatedRow.getByRole("cell", { name: "Inactivo", exact: true })).toBeVisible();
  await panel.getByLabel("Estado").selectOption("active");
  await expect(panel.getByText("No hay resultados para esos filtros.")).toBeVisible();
});

test("proveedores: alta móvil con logo, tarifa y retiro del logo", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { writes } = await openAdmin(page, baseURL, "admin");
  await page.getByRole("button", { name: "Proveedores", exact: true }).click();
  await page.getByRole("button", { name: "Nuevo proveedor" }).click();
  const modal = page.getByRole("dialog");
  await modal.getByLabel("Nombre", { exact: true }).fill("Proveedor de prueba");
  await modal.getByLabel("Contacto").fill("Contacto ficticio");
  await modal.getByLabel("Dirección").fill("Calle 123");
  await modal.getByLabel("Observaciones internas").fill("Acuerdo de prueba");
  await modal.getByRole("combobox", { name: "Logo", exact: true }).selectOption({ label: LOGO.name });
  await modal.getByLabel("Colaboración").selectOption("both");
  await modal.getByLabel(ACTIVITY.name).check();
  await modal.getByLabel("Buscar experiencias", { exact: true }).fill("bicicleta");
  await expect(modal.getByLabel(ACTIVITY.name)).toBeHidden();
  await expect(modal.getByText(`Seleccionadas: ${ACTIVITY.name}`)).toBeVisible();
  await expect(modal.getByLabel(OTHER.name)).toBeVisible();
  await modal.getByRole("button", { name: "Agregar tarifa" }).click();
  await modal.getByLabel("Buscar experiencia para la tarifa").fill("experiencia");
  await expect(modal.getByRole("combobox", { name: "Experiencia", exact: true }).locator("option")).toHaveCount(2);
  await modal.getByRole("combobox", { name: "Experiencia", exact: true }).selectOption(ACTIVITY.id);
  await modal.getByRole("spinbutton", { name: "Importe" }).fill("1500");
  await modal.getByLabel("Moneda").selectOption("UYU");
  await modal.getByLabel("Modalidad").selectOption("service");
  for (const name of ["Cancelar", "Guardar"]) {
    const box = await modal.getByRole("button", { name, exact: true }).boundingBox();
    expect(box.y + box.height).toBeLessThan(812);
  }
  await modal.getByRole("button", { name: "Guardar" }).click();
  await expect(modal.getByRole("heading", { name: "Proveedor de prueba" })).toBeVisible();
  await expect(modal.locator("#ops-people-read img")).toHaveAttribute("src", new RegExp(LOGO.path + "$"));
  expect(writes[0]).toMatchObject({ kind: "providers", method: "POST", body: {
    collaboration: "both", logoPath: LOGO.path, name: "Proveedor de prueba",
    address: "Calle 123", internalNotes: "Acuerdo de prueba",
    rates: [{ activityId: ACTIVITY.id, amount: 1500, currency: "UYU", unit: "service" }]
  } });
  await modal.getByRole("button", { name: "Editar ficha" }).click();
  await modal.getByRole("combobox", { name: "Logo", exact: true }).selectOption("");
  await modal.getByRole("button", { name: "Guardar" }).click();
  await expect(modal.getByRole("button", { name: "Editar ficha" })).toBeVisible();
  await expect(modal.locator("#ops-people-read img")).toHaveCount(0);
  expect(writes[1]).toEqual({ kind: "providers", method: "PATCH", body: { logoPath: null } });
  await modal.getByRole("button", { name: "Editar ficha" }).click();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a41sAAAAASUVORK5CYII=";
  await modal.getByLabel("Cargar un logo nuevo", { exact: false }).setInputFiles({
    name: "logo.png", mimeType: "image/png", buffer: Buffer.from(png, "base64")
  });
  await modal.getByRole("button", { name: "Guardar" }).click();
  await expect(modal.locator("#ops-people-read img")).toHaveAttribute("src", new RegExp(`/providers/${PROVIDER_ID}/logo$`));
  expect(writes[2].body.logoUpload).toEqual({ contentType: "image/png", base64: png });
});

for (const [module, label, viewport] of [
  ["Guías", "Guía Ficción", { width: 1280, height: 800 }],
  ["Proveedores", "Proveedor UAT", { width: 375, height: 700 }]
]) {
  test(`${module}: actividades, filtros y modal existente de Reservas`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    const { reservationWrites } = await openAdmin(page, baseURL, "admin", { assigned: true });
    await page.getByRole("button", { name: module, exact: true }).click();
    await page.getByRole("button", { name: `Ver ficha: ${label}` }).click();
    const profile = page.locator("#ops-people-dialog");
    if (module === "Proveedores") {
      await expect(profile.getByRole("link", { name: "Abrir WhatsApp" })).toHaveAttribute("href", "https://wa.me/59899123456");
    }
    const general = profile.getByRole("tab", { name: "Información general" });
    await general.focus();
    await page.keyboard.press("ArrowRight");
    await expect(profile.getByRole("tab", { name: "Actividades asignadas" })).toBeFocused();
    const schedule = profile.getByRole("region", { name: "Actividades asignadas" });
    await expect(schedule).toBeVisible();
    await expect(schedule.getByText("5 pax")).toBeVisible();
    if (module === "Guías") await expect(profile.getByText("Pendientes de revisión")).toBeVisible();
    await profile.getByRole("button", { name: "Día", exact: true }).click();
    await expect(schedule.locator(".ops-schedule-day")).toBeVisible();
    await profile.getByRole("button", { name: "Mes", exact: true }).click();
    await expect(schedule.locator(".ops-calendar")).toBeVisible();
    await profile.getByRole("button", { name: "Tablero", exact: true }).click();
    expect(await schedule.locator(".ops-kanban-column").count()).toBeGreaterThanOrEqual(28);
    await profile.getByRole("button", { name: "Semana", exact: true }).click();
    await expect(schedule.locator(".ops-kanban-column")).toHaveCount(7);
    await profile.getByLabel("Estado operativo").selectOption("completed");
    await expect(profile.getByText("No hay actividades para esos filtros.")).toBeVisible();
    await expect(schedule).toBeVisible();
    await expect(schedule.locator(".ops-kanban-column")).toHaveCount(7);
    await profile.getByLabel("Estado operativo").selectOption("");
    await schedule.getByText("2 reservas", { exact: true }).click();
    await expect(schedule.getByRole("button", { name: "SA-1002" })).toBeVisible();
    await schedule.getByRole("button", { name: "SA-1001" }).click();
    const reservation = page.locator("#res-detail-modal");
    await expect(reservation.getByRole("heading", { name: ACTIVITY.name, exact: true, level: 3 })).toBeVisible();
    await reservation.getByRole("button", { name: "Editar reserva" }).click();
    await reservation.locator("#res-c-first").fill("Cliente editado");
    await reservation.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(reservation.getByText("Cambios guardados.")).toBeVisible();
    expect(reservationWrites[0].customer.firstName).toBe("Cliente editado");
    await page.keyboard.press("Escape");
    await expect(reservation).toBeHidden();
    await expect(profile).toBeVisible();
    await expect(schedule.getByRole("button", { name: "SA-1001" })).toBeFocused();
  });
}

for (const [action, expected] of [
  ["Sumar a la salida existente", { mode: "join", departureId: "departure-compatible" }],
  ["Crear salida independiente", { mode: "independent" }]
]) {
  test(`reservas compatibles: ${action.toLowerCase()}`, async ({ page, baseURL }) => {
    const { reservationWrites, compatibilityRequests } = await openAdmin(page, baseURL, "operations", { compatible: true });
    await page.getByRole("button", { name: "Reservas", exact: true }).click();
    await page.getByRole("button", { name: "Nueva reserva" }).click();
    const card = page.locator(".res-item-card");
    await card.locator(".js-act").selectOption(ACTIVITY.id);
    await card.locator(".js-adults").fill("3");
    await card.locator(".js-lang").selectOption("en");
    await card.locator(".js-date").fill("2027-01-05");
    await card.locator(".js-time").fill("10:30");
    await page.locator("#btn-res-save").click();
    const match = page.getByRole("dialog", { name: "Encontramos una salida compatible" });
    await expect(match.getByText("Responsable: Adrián")).toBeVisible();
    await expect(match.getByText("Pasajeros actuales: 2 · Nuevos: 3 · Total: 5")).toBeVisible();
    await match.getByRole("button", { name: action }).click();
    await expect.poll(() => reservationWrites.length).toBe(1);
    expect(compatibilityRequests).toHaveLength(1);
    expect(reservationWrites[0].items[0].departureChoice).toEqual(expected);
  });
}

test("admin CSRF 403 does not look like a missing people permission", async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await page.addInitScript(() => {
    window.SACRAMENTO_ADMIN_API_BASE = location.origin;
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/")) return route.continue();
    if (pathname === "/api/ops/auth/me") {
      return route.fulfill({ json: { user: { role: "admin", displayName: "Cuenta de prueba" }, csrf: "token" } });
    }
    if (pathname === "/api/ops/catalog/activities") return route.fulfill({ json: { items: [ACTIVITY] } });
    if (pathname === "/api/ops/people/guides" && request.method() === "GET") {
      return route.fulfill({ json: { items: [{ id: GUIDE_ID, firstName: "Nela", lastName: "Test", isActive: true, languages: ["es"] }] } });
    }
    if (pathname.endsWith(`/guides/${GUIDE_ID}`) && request.method() === "GET") {
      return route.fulfill({ json: { item: { id: GUIDE_ID, firstName: "Nela", lastName: "Test", isActive: true, languages: ["es"], activityIds: [] } } });
    }
    if (pathname.endsWith(`/guides/${GUIDE_ID}`) && request.method() === "PATCH") {
      return route.fulfill({ status: 403, json: { error: "CSRF inválido." } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/Home/admin.html");
  await page.getByRole("button", { name: "Guías", exact: true }).click();
  await page.getByRole("button", { name: "Ver ficha: Nela Test" }).click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", { name: "Editar ficha" }).click();
  await modal.getByLabel("Inglés", { exact: true }).check();
  await modal.getByRole("button", { name: "Guardar" }).click();
  await expect(modal.getByText("La sesión de seguridad venció", { exact: false })).toBeVisible();
  await expect(modal.getByText("Solo Administrador y Operaciones pueden gestionar estas fichas.")).toHaveCount(0);
});

test("finanzas ve el aviso de acceso sin consultar fichas", async ({ page, baseURL }) => {
  const { calls, writes } = await openAdmin(page, baseURL, "finance");
  for (const [module, singular, plural] of [["Guías", "guía", "guías"], ["Proveedores", "proveedor", "proveedores"]]) {
    await page.getByRole("button", { name: module, exact: true }).click();
    await expect(page.getByText(`Solo Administrador y Operaciones pueden gestionar ${plural}.`)).toBeVisible();
    await expect(page.getByRole("button", { name: `Nuevo ${singular}` })).toHaveCount(0);
  }
  expect(calls.filter((path) => path.startsWith("/api/ops/people/"))).toEqual([]);
  expect(writes).toEqual([]);
});
