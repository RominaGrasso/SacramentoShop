/**
 * CSRF cookie-first client for Admin ops. Retry at most once, and only after
 * an explicit "CSRF inválido." response. Mutations never reach the server
 * handler on that first 403 (requireOpsSession rejects before next()).
 */
(function (global) {
  const CSRF_COOKIE = "sacramento_ops_csrf";

  function createOpsCsrfClient(deps) {
    const fetchFn = deps.fetch;
    const readCookie = deps.readCookie;
    const getApiBase = deps.getApiBase || (() => "");
    let memoryToken = deps.initialToken || "";

    function getCsrf() {
      return readCookie(CSRF_COOKIE) || memoryToken || "";
    }

    function setMemoryToken(token) {
      memoryToken = token || "";
    }

    function captureCsrfFromResponse(res) {
      const next = res?.headers?.get?.("X-CSRF-Token");
      if (next) memoryToken = next;
      const fromCookie = readCookie(CSRF_COOKIE);
      if (fromCookie) memoryToken = fromCookie;
    }

    function apiHeaders(extra) {
      const headers = Object.assign({ Accept: "application/json" }, extra || {});
      const csrf = getCsrf();
      if (csrf) headers["X-CSRF-Token"] = csrf;
      return headers;
    }

    async function refreshCsrf() {
      const res = await fetchFn(`${getApiBase()}/api/ops/auth/me`, {
        credentials: "include",
        headers: apiHeaders()
      });
      captureCsrfFromResponse(res);
      const data = await res.json().catch(() => ({}));
      if (data?.csrf) memoryToken = readCookie(CSRF_COOKIE) || data.csrf;
      return getCsrf();
    }

    async function fetchOps(path, options = {}) {
      const send = () =>
        fetchFn(`${getApiBase()}${path}`, {
          credentials: "include",
          method: options.method || "GET",
          headers: apiHeaders(options.json ? { "Content-Type": "application/json" } : {}),
          body: options.json ? JSON.stringify(options.json) : options.body,
          signal: options.signal
        });
      let res = await send();
      captureCsrfFromResponse(res);
      if (res.status === 403 && !options.skipCsrfRetry) {
        const peek = await res.clone().json().catch(() => ({}));
        if (peek.error === "CSRF inválido.") {
          await refreshCsrf();
          res = await send();
          captureCsrfFromResponse(res);
        }
      }
      return res;
    }

    return {
      getCsrf,
      setMemoryToken,
      captureCsrfFromResponse,
      apiHeaders,
      refreshCsrf,
      fetchOps
    };
  }

  global.SacramentoOpsCsrf = { CSRF_COOKIE, createOpsCsrfClient };
})(typeof window !== "undefined" ? window : globalThis);
