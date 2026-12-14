const { test, expect } = require("./fixtures");

test.describe("Ops auth UI", () => {
  test("admin login markup is cookie-based and has no JWT storage key", async ({ request }) => {
    const pageRes = await request.get("/Home/admin.html");
    expect(pageRes.status()).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('id="login-form"');
    expect(html).toContain('type="email"');
    expect(html).toContain("login-forgot-form");
    expect(html).toContain("admin.css");
    expect(html).toContain("sacramento-logo-new.svg");
    expect(html).toContain("ops-dashboard-hello");
    expect(html).not.toContain("API base");
    expect(html).not.toContain("styles.css");
    expect(html).not.toContain("sacramento_admin_jwt");

    const jsRes = await request.get("/Home/admin.js");
    expect(jsRes.status()).toBe(200);
    const js = await jsRes.text();
    expect(js).toMatch(/credentials:\s*["']include["']/);
    expect(js).toContain("/api/ops/auth/login");
    expect(html).toContain("admin-ops-csrf.js");
    expect(js).not.toMatch(/localStorage\.setItem/);
    expect(js).not.toMatch(/sessionStorage\.setItem/);
    expect(js).not.toContain("sacramento_admin_jwt");
  });

  test("login form is usable on a narrow viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/Home/admin.html");
    await expect(page.locator("#login-form")).toBeVisible();
    await expect(page.locator("#login-user")).toBeVisible();
    await expect(page.locator("#btn-login")).toBeVisible();
    await expect(page.locator(".admin-logo")).toBeVisible();
    await expect(page.locator("#api-base-display")).toHaveCount(0);
    const storage = await page.evaluate(() => ({
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage)
    }));
    expect(storage.local.join(" ")).not.toMatch(/token|jwt|sid/i);
    expect(storage.session.join(" ")).not.toMatch(/token|jwt|sid/i);
  });

  test("set-password page is noindex", async ({ request }) => {
    const res = await request.get("/Home/admin-set-password.html");
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/noindex/i);
    expect(html).toContain("¡Tu cuenta está lista!");
    expect(html).toContain("Ingresar al Portal de Guías");
    expect(html).toContain("admin-set-password.js");
    expect(html).toContain('id="set-password-ready"');
  });
});
