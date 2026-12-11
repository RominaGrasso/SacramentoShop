const { test, expect } = require("./fixtures");

test.describe("Admin operations foundation", () => {
  test("admin stays noindex and includes modular nav chrome", async ({ request }) => {
    const res = await request.get("/Home/admin.html");
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/noindex/i);
    expect(html).toContain('id="login-form"');
    expect(html).toContain('id="view-payments"');
    expect(html).toContain("admin.js");
    expect(html).toContain("admin-ops-nav.js");
    expect(html).toContain("admin-ops-notices.js");
    expect(html).toContain("admin-ops-board.js");
    expect(html).toContain("Experiencias de hoy");
    expect(html).toContain("Actividades de hoy");
    expect(html).toContain("ops-agenda-body");
    expect(html).toContain("Avisos operativos");
    expect(html).toContain("Importe a cobrar al pasajero");
    expect(html).toContain('id="res-detail-modal"');
    expect(html).toContain('id="btn-res-modal-edit"');
    expect(html).toContain("Editar reserva");
    expect(html).toContain('id="ops-module-nav"');
    for (const moduleId of [
      "dashboard",
      "reservations",
      "agenda",
      "guides",
      "providers",
      "payments",
      "settings"
    ]) {
      expect(html).toContain(`data-ops-module="${moduleId}"`);
    }
    expect(html).not.toContain('data-ops-module="imports"');
    expect(html).not.toContain('data-ops-module="profitability"');
    expect(html).not.toContain("Volver al sitio");
    expect(html).not.toContain("sacramento_admin_jwt");
  });

  test("admin and set-password share the saturated blue palette", async ({ request }) => {
    const cssRes = await request.get("/Home/admin.css?v=20261211agenda1");
    expect(cssRes.status()).toBe(200);
    const css = await cssRes.text();
    expect(css).toContain("--admin-blue: #2878c8");
    expect(css).toContain("--admin-ink: #1e3a5f");
    expect(css).toContain("--admin-blue-active: #1967b3");
    expect(css).toContain("--admin-white: #ffffff");
    expect(css).toContain("--admin-page: #8eb6de");
    expect(css).toContain("@media (max-width: 640px)");
    expect(css).not.toContain("#66a6e6");
    const admin = await request.get("/Home/admin.html");
    const password = await request.get("/Home/admin-set-password.html");
    expect(await admin.text()).toContain("admin.css?v=20261211agenda1");
    expect(await password.text()).toContain("admin.css?v=20261211dash1");
  });

  test("reservation form links to Spanish public experience pages", async ({ request }) => {
    const js = await (await request.get("/Home/admin-ops-reservations.js?v=20261211dash2")).text();
    expect(js).toContain("Ver experiencia en la web");
    expect(js).toContain('target="_blank"');
    expect(js).toContain("Consultá la descripción y los servicios incluidos en esta experiencia");
    expect(js).toContain("isPublicCatalog");
    expect(js).toContain("publicUrl");
    expect(js).toContain('code === "web"');
    expect(js).toContain("startLocationKind");
    expect(js).toContain('"unset"');
    expect(js).toContain("showModalRead");
    expect(js).toContain("Guardar cambios");
    expect(js).toContain("openDetail");
  });
});
