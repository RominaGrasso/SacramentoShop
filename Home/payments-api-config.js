/**
 * Single source of truth for Sacramento payments API (Render production + local dev).
 * Load before admin.js, orders.js, payment-pages.js, or index.js rent/payment helpers.
 *
 * Optional override (staging / local): window.SACRAMENTO_PAYMENTS_API_BASE = "https://...";
 * On localhost / 127.0.0.1 the override is ignored unless it is a loopback URL
 * (so it cannot point at production Render).
 */
(function (global) {
  "use strict";

  /** Live Plexo backend on Render (service name includes "test", but this is production). */
  const PRODUCTION_BASE = "https://sacramento-payments-test.onrender.com";
  const LOCAL_BASE = "http://localhost:8787";
  const LOCAL_LOOPBACK_BASE = "http://127.0.0.1:8787";

  function isLocalDevHost() {
    if (typeof window === "undefined") return false;
    const host = String(window.location?.hostname || "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1";
  }

  function hostnameOf(value) {
    try {
      return new URL(String(value || "")).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  }

  function isLoopbackPaymentsBase(value) {
    const raw = String(value || "").replace(/\/+$/, "");
    if (!raw) return false;
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      const host = u.hostname.toLowerCase();
      return host === "localhost" || host === "127.0.0.1";
    } catch {
      return false;
    }
  }

  function isProductionRenderBase(value) {
    const host = hostnameOf(String(value || "").replace(/\/+$/, "") || value);
    if (host && /\.onrender\.com$/i.test(host)) return true;
    return /sacramento-payments-test\.onrender\.com/i.test(String(value || ""));
  }

  function readOverrideBase() {
    if (typeof window === "undefined" || window.SACRAMENTO_PAYMENTS_API_BASE == null) return "";
    return String(window.SACRAMENTO_PAYMENTS_API_BASE).replace(/\/+$/, "");
  }

  function localPaymentsApiBase() {
    const override = readOverrideBase();
    if (override && isLoopbackPaymentsBase(override) && !isProductionRenderBase(override)) {
      return override;
    }
    const host =
      typeof window !== "undefined" ? String(window.location?.hostname || "").toLowerCase() : "";
    if (host === "127.0.0.1") return LOCAL_LOOPBACK_BASE;
    return LOCAL_BASE;
  }

  function resolvePaymentsApiBase() {
    if (isLocalDevHost()) return localPaymentsApiBase();
    const override = readOverrideBase();
    if (override) return override;
    return PRODUCTION_BASE;
  }

  /** Candidate URLs for POST /api/payments/resolve (and similar). */
  function buildResolveEndpointCandidates(endpointRaw) {
    const endpoint = String(endpointRaw || "/api/payments/resolve").trim();
    const isAbsolute = /^https?:\/\//i.test(endpoint);
    const candidates = [];
    const local = isLocalDevHost();
    const productionBase = PRODUCTION_BASE;
    const localBase = LOCAL_BASE;
    const resolvedBase = resolvePaymentsApiBase();

    if (local) {
      if (isAbsolute) {
        if (isLoopbackPaymentsBase(endpoint) && !isProductionRenderBase(endpoint)) {
          candidates.push(endpoint);
        }
      } else if (endpoint.startsWith("/")) {
        candidates.push(`${resolvedBase}${endpoint}`);
        if (resolvedBase !== localBase) candidates.push(`${localBase}${endpoint}`);
        if (resolvedBase !== LOCAL_LOOPBACK_BASE) {
          candidates.push(`${LOCAL_LOOPBACK_BASE}${endpoint}`);
        }
        if (typeof window !== "undefined" && window.location?.origin && window.location.protocol !== "file:") {
          candidates.push(endpoint);
        }
      } else {
        const path = `/${endpoint.replace(/^\.?\//, "")}`;
        candidates.push(`${resolvedBase}${path}`);
        candidates.push(`${localBase}${path}`);
        candidates.push(`${LOCAL_LOOPBACK_BASE}${path}`);
      }
    } else if (isAbsolute) {
      candidates.push(endpoint);
    } else if (endpoint.startsWith("/")) {
      // Static site (Netlify / Deploy Previews): same-origin /api/* does not exist — Render first.
      candidates.push(`${productionBase}${endpoint}`);
      if (typeof window !== "undefined" && window.location?.origin && window.location.protocol !== "file:") {
        candidates.push(endpoint);
      }
    } else {
      const path = `/${endpoint.replace(/^\.?\//, "")}`;
      candidates.push(endpoint);
      candidates.push(`${productionBase}${path}`);
    }

    if (typeof window !== "undefined" && window.location?.protocol === "file:") {
      const path = endpoint.startsWith("/")
        ? endpoint
        : `/${endpoint.replace(/^\/+/, "")}`;
      candidates.unshift(`${localBase}${path}`, `${LOCAL_LOOPBACK_BASE}${path}`);
    }

    const unique = [...new Set(candidates.filter(Boolean))];
    if (local) {
      return unique.filter((url) => !isProductionRenderBase(url));
    }
    return unique;
  }

  const PREWARM_SESSION_KEY = "sacramento_payments_prewarm_v1";
  const PREWARM_TIMEOUT_MS = 6000;

  /**
   * Silent one-shot prewarm per browser session so Render wakes before "Reservar".
   * Does not block UI or change reserve/WhatsApp flow.
   * On localhost this targets the local API only.
   */
  function prewarmPaymentsBackend() {
    if (typeof window === "undefined" || typeof fetch !== "function") return;
    if (window.location?.protocol === "file:") return;
    try {
      if (sessionStorage.getItem(PREWARM_SESSION_KEY)) return;
      sessionStorage.setItem(PREWARM_SESSION_KEY, "1");
    } catch (_) {
      return;
    }

    const base = resolvePaymentsApiBase();
    if (isLocalDevHost() && isProductionRenderBase(base)) return;
    const url = `${base}/health`;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer =
      controller && typeof window.setTimeout === "function"
        ? window.setTimeout(() => controller.abort(), PREWARM_TIMEOUT_MS)
        : null;

    fetch(url, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
      signal: controller ? controller.signal : undefined
    })
      .catch(function () {})
      .finally(function () {
        if (timer != null) window.clearTimeout(timer);
      });
  }

  const api = {
    PRODUCTION_BASE,
    LOCAL_BASE,
    isLocalDevHost,
    resolvePaymentsApiBase,
    buildResolveEndpointCandidates,
    prewarmPaymentsBackend
  };

  if (typeof window !== "undefined") {
    window.SacramentoPaymentsApi = api;
    prewarmPaymentsBackend();
  }
  if (typeof global !== "undefined") {
    global.SacramentoPaymentsApi = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
