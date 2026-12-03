import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

export const API_ORIGIN = "http://127.0.0.1:18787";
export const STATIC_ORIGIN = "http://127.0.0.1:14173";

const testsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const STORE_FILE = path.join(testsDir, ".tmp", "store", "payment-links.json");
export const BACKEND_BLOCKED_LOG = path.join(testsDir, ".tmp", "backend-blocked-fetch.log");

export function rewriteMockPaymentUrl(url) {
  const value = String(url || "");
  try {
    const parsed = new URL(value);
    const session = String(parsed.searchParams.get("sessionId") || parsed.pathname.split("/").filter(Boolean).pop() || "sess");
    const clean = session.replace(/^mock_/, "sess_");
    return `https://secure.plexo.com.uy/checkout/${clean}`;
  } catch {
    return "https://secure.plexo.com.uy/checkout/sess_test";
  }
}

export function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeStore(items) {
  fs.writeFileSync(STORE_FILE, JSON.stringify(items, null, 2));
}

export function patchStoreByFingerprint(fingerprint, patch) {
  const items = readStore();
  const idx = items.findIndex((row) => row.fingerprint === fingerprint);
  if (idx < 0) throw new Error(`store row not found for ${fingerprint}`);
  items[idx] = { ...items[idx], ...patch, updatedAt: new Date().toISOString() };
  writeStore(items);
  return items[idx];
}

function isAllowedUrl(raw) {
  if (!raw) return true;
  if (/^(data:|blob:|about:)/i.test(raw)) return true;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname;
  const port = url.port;
  if (host === "127.0.0.1" || host === "localhost") {
    return port === "14173" || port === "18787" || port === "";
  }
  return false;
}

const isolationByContext = new WeakMap();

export async function attachIsolation(page, options = {}) {
  const existing = isolationByContext.get(page.context());
  if (existing && !options.force) return existing;

  const lang = options.lang || "en";
  const blocked = [];
  const jsErrors = [];
  const resolves = [];
  const control = {
    delayResolveMs: Number(options.delayResolveMs) || 0,
    overrideStatus: options.overrideStatus || 0,
    overrideBody: options.overrideBody || null
  };

  const context = page.context();
  context.on("page", (p) => {
    p.on("pageerror", (err) => {
      jsErrors.push(String(err && err.message ? err.message : err));
    });
  });
  page.on("pageerror", (err) => {
    jsErrors.push(String(err && err.message ? err.message : err));
  });

  await context.addInitScript(
    ({ apiOrigin, language, realPaymentsConfig, apiBaseOverride }) => {
      try {
        localStorage.setItem("selectedLanguage", language);
        localStorage.setItem("sacramentoLanguageChosen", "1");
        localStorage.setItem("sacramentoCookieConsent", "rejected");
        localStorage.setItem("sacramentoWelcomeSeen", "1");
      } catch {
        /* ignore */
      }
      if (realPaymentsConfig) {
        if (apiBaseOverride === null) {
          try {
            delete window.SACRAMENTO_PAYMENTS_API_BASE;
          } catch {
            window.SACRAMENTO_PAYMENTS_API_BASE = "";
          }
        } else if (typeof apiBaseOverride === "string") {
          window.SACRAMENTO_PAYMENTS_API_BASE = apiBaseOverride;
        }
        return;
      }
      window.SACRAMENTO_PAYMENTS_API_BASE = apiOrigin;
      window.SacramentoPaymentsApi = {
        PRODUCTION_BASE: apiOrigin,
        LOCAL_BASE: apiOrigin,
        isLocalDevHost: () => true,
        resolvePaymentsApiBase: () => apiOrigin,
        buildResolveEndpointCandidates: (endpointRaw) => {
          const endpoint = String(endpointRaw || "/api/payments/resolve").trim();
          if (/^https?:\/\//i.test(endpoint)) {
            try {
              return [`${apiOrigin}${new URL(endpoint).pathname}`];
            } catch {
              return [`${apiOrigin}/api/payments/resolve`];
            }
          }
          const pathName = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
          return [`${apiOrigin}${pathName}`];
        },
        prewarmPaymentsBackend: () => {}
      };
    },
    {
      apiOrigin: API_ORIGIN,
      language: lang,
      realPaymentsConfig: Boolean(options.realPaymentsConfig),
      apiBaseOverride: Object.prototype.hasOwnProperty.call(options, "apiBaseOverride")
        ? options.apiBaseOverride
        : undefined
    }
  );

  await context.route("**/*", async (route) => {
    const request = route.request();
    const raw = request.url();
    let urlObj;
    try {
      urlObj = new URL(raw);
    } catch {
      urlObj = null;
    }
    if (urlObj && urlObj.pathname.startsWith("/api/payments/")) {
      if (control.delayResolveMs > 0 && request.method() === "POST" && urlObj.pathname.endsWith("/resolve")) {
        await new Promise((r) => setTimeout(r, control.delayResolveMs));
      }
      if (control.abortResolve && request.method() === "POST" && urlObj.pathname.endsWith("/resolve")) {
        resolves.push({
          status: 0,
          body: null,
          requestBody: request.postDataJSON()
        });
        await route.abort("connectionrefused");
        return;
      }
      if (control.overrideStatus && request.method() === "POST" && urlObj.pathname.endsWith("/resolve")) {
        const json = control.overrideBody || { error: "forced", code: "CHECKOUT_AMBIGUOUS" };
        resolves.push({
          status: control.overrideStatus,
          body: json,
          requestBody: request.postDataJSON()
        });
        await route.fulfill({
          status: control.overrideStatus,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(json)
        });
        return;
      }
      const target = `${API_ORIGIN}${urlObj.pathname}${urlObj.search}`;
      const proxied = await fetch(target, {
        method: request.method(),
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: request.method() === "GET" ? undefined : request.postData() || "{}"
      });
      let json = null;
      try {
        json = await proxied.json();
      } catch {
        json = null;
      }
      if (json && json.paymentUrl) {
        json.paymentUrl = rewriteMockPaymentUrl(json.paymentUrl);
      }
      if (request.method() === "POST" && urlObj.pathname.endsWith("/resolve")) {
        resolves.push({
          status: proxied.status,
          body: json,
          requestBody: request.postDataJSON()
        });
      }
      const retryAfter = proxied.headers.get("Retry-After");
      await route.fulfill({
        status: proxied.status,
        headers: {
          "content-type": "application/json",
          ...(retryAfter ? { "Retry-After": retryAfter } : {})
        },
        body: JSON.stringify(json == null ? {} : json)
      });
      return;
    }
    if (isAllowedUrl(raw)) {
      await route.continue();
      return;
    }
    blocked.push(raw);
    if (/wa\.me|api\.whatsapp.com/i.test(raw)) {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>blocked-whatsapp</title><p>blocked-whatsapp</p>"
      });
      return;
    }
    if (/secure\.plexo\.com\.uy/i.test(raw)) {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>simulated-checkout</title><p>simulated-checkout</p>"
      });
      return;
    }
    await route.fulfill({ status: 204, body: "" });
  });

  const api = {
    blocked,
    jsErrors,
    resolves,
    control,
    expectNoJsErrors() {
      expect(jsErrors, jsErrors.join("\n")).toEqual([]);
    },
    expectNoExternalAttempts() {
      // `blocked` is the list of third-party URLs intercepted and never fetched.
      expect(blocked.some((url) => /onrender\.com|pagos\.plexo\.com|handy\.uy/i.test(url))).toBe(false);
    }
  };
  isolationByContext.set(context, api);
  return api;
}

export async function configureCabal(page) {
  await page.goto("/Actividades/cabal.html", { waitUntil: "domcontentloaded" });
  const welcome = page.locator("#sacramentoWelcomeModal");
  if (await welcome.isVisible().catch(() => false)) {
    await page.locator("#sacramentoWelcomeModal button, #sacramentoWelcomeModal .btn").first().click();
  }
  await expect(page.locator("#cabalCreateBtn")).toBeVisible();
  await page.locator("#cabalCreateBtn").click({ force: true });
  await expect(page.locator("#popupCabalBooking")).toBeVisible();
  await page.locator('input[name="cabalRide"][value="playa"]').check();
  await page.locator('input[name="cabalDeparture"][value="11:00"]').check();
  await page.locator("#cabalGuestsPlus").click();
  await page.locator('input[name="cabalTransport"][value="yes"]').check();
  await page.locator("#saveCabalBooking").click();
  const summary = page.locator("#cabalBookingSummary");
  await expect(summary).toContainText("11:00");
  await expect(summary.locator("a.total-btn")).toBeVisible();
}

export async function clickReserveCaptureWhatsApp(page) {
  const popupPromise = page.waitForEvent("popup", { timeout: 8000 }).catch(() => null);
  await page.locator("#cabalBookingSummary a.total-btn").click();
  const popup = await popupPromise;
  if (popup) {
    await popup.waitForURL(/wa\.me|api\.whatsapp\.com|secure\.plexo/, {
      timeout: 25000,
      waitUntil: "domcontentloaded"
    });
    return { url: popup.url(), popup };
  }
  await page.waitForURL(/wa\.me|api\.whatsapp\.com/, { timeout: 25000, waitUntil: "domcontentloaded" });
  return { url: page.url(), popup: null };
}

export function paymentUrlFromWhatsAppHref(href) {
  const url = new URL(href);
  const text = url.searchParams.get("text") || "";
  const match = text.match(/https:\/\/secure\.plexo\.com\.uy\/checkout\/[^\s]+/);
  return match ? match[0] : "";
}
