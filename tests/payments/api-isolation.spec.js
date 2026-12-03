import { test, expect } from "@playwright/test";
import { attachIsolation } from "./helpers/e2e.js";

const RENDER = "https://sacramento-payments-test.onrender.com";

async function inspectPaymentsApi(page) {
  return page.evaluate(() => {
    const api = window.SacramentoPaymentsApi;
    const base = api && typeof api.resolvePaymentsApiBase === "function" ? api.resolvePaymentsApiBase() : "";
    const candidates =
      api && typeof api.buildResolveEndpointCandidates === "function"
        ? api.buildResolveEndpointCandidates("/api/payments/resolve")
        : [];
    const ordersCandidates =
      typeof sacramentoBuildResolveEndpointCandidates === "function"
        ? sacramentoBuildResolveEndpointCandidates("/api/payments/resolve")
        : [];
    return {
      base,
      candidates,
      ordersCandidates,
      productionConstant: api ? api.PRODUCTION_BASE : ""
    };
  });
}

test.describe("payments API environment isolation", () => {
  test("Home on localhost does not target Render", async ({ page }) => {
    const iso = await attachIsolation(page, { realPaymentsConfig: true, force: true });
    await page.goto("/Home/index.html", { waitUntil: "domcontentloaded" });
    const info = await inspectPaymentsApi(page);
    expect(info.productionConstant).toBe(RENDER);
    expect(info.base).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):8787$/);
    expect(info.candidates.join(" ")).not.toMatch(/onrender\.com/i);
    expect(iso.blocked.some((url) => /onrender\.com/i.test(url))).toBe(false);
    iso.expectNoJsErrors();
  });

  test("Cabalgata on localhost does not target Render", async ({ page }) => {
    const iso = await attachIsolation(page, { realPaymentsConfig: true, force: true });
    await page.goto("/Actividades/cabal.html", { waitUntil: "domcontentloaded" });
    const info = await inspectPaymentsApi(page);
    expect(info.ordersCandidates.join(" ")).not.toMatch(/onrender\.com/i);
    expect(iso.blocked.some((url) => /onrender\.com/i.test(url))).toBe(false);
    iso.expectNoJsErrors();
  });

  test("payment result pages on localhost do not target Render", async ({ page }) => {
    const iso = await attachIsolation(page, { realPaymentsConfig: true, force: true });
    await page.goto("/Home/payment-failed.html", { waitUntil: "domcontentloaded" });
    const info = await inspectPaymentsApi(page);
    expect(info.base).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):8787$/);
    expect(info.candidates.join(" ")).not.toMatch(/onrender\.com/i);
    expect(iso.blocked.some((url) => /onrender\.com/i.test(url))).toBe(false);
    iso.expectNoJsErrors();
  });

  test("valid loopback override is accepted", async ({ page }) => {
    const iso = await attachIsolation(page, {
      realPaymentsConfig: true,
      force: true,
      apiBaseOverride: "http://127.0.0.1:18787"
    });
    await page.goto("/Home/index.html", { waitUntil: "domcontentloaded" });
    const info = await inspectPaymentsApi(page);
    expect(info.base).toBe("http://127.0.0.1:18787");
    expect(info.candidates.some((url) => url.includes("127.0.0.1:18787"))).toBe(true);
    expect(info.candidates.join(" ")).not.toMatch(/onrender\.com/i);
    expect(iso.blocked.some((url) => /onrender\.com/i.test(url))).toBe(false);
  });

  test("override to production Render is blocked on localhost", async ({ page }) => {
    const iso = await attachIsolation(page, {
      realPaymentsConfig: true,
      force: true,
      apiBaseOverride: RENDER
    });
    await page.goto("/Home/payment-pending.html", { waitUntil: "domcontentloaded" });
    const info = await inspectPaymentsApi(page);
    expect(info.base).not.toContain("onrender.com");
    expect(info.base).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):8787$/);
    expect(info.candidates.join(" ")).not.toMatch(/onrender\.com/i);
    expect(iso.blocked.some((url) => /onrender\.com/i.test(url))).toBe(false);
    iso.expectNoJsErrors();
  });
});
