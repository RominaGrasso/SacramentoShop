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
    expect(html).toContain('id="ops-module-nav"');
    for (const moduleId of [
      "dashboard",
      "reservations",
      "agenda",
      "guides",
      "providers",
      "imports",
      "payments",
      "profitability",
      "settings"
    ]) {
      expect(html).toContain(`data-ops-module="${moduleId}"`);
    }
    expect(html).not.toContain("sacramento_admin_jwt");
  });
});
