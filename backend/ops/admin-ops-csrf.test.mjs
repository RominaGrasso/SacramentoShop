import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../Home/admin-ops-csrf.js"),
  "utf8"
);

function loadClient(deps) {
  const context = { window: {}, globalThis: null };
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.window.SacramentoOpsCsrf.createOpsCsrfClient(deps);
}

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers }
  });
}

test("frontend fetchOps retries once only after CSRF inválido and does not write twice", async () => {
  const calls = [];
  let cookie = "stale-token";
  const client = loadClient({
    getApiBase: () => "",
    readCookie: (name) => (name === "sacramento_ops_csrf" ? cookie : ""),
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || "GET", header: init.headers?.["X-CSRF-Token"] });
      if (String(url).endsWith("/api/ops/auth/me")) {
        cookie = "fresh-token";
        return jsonResponse(200, { ok: true, csrf: "fresh-token" }, { "X-CSRF-Token": "fresh-token" });
      }
      if (init.headers?.["X-CSRF-Token"] !== "fresh-token") {
        return jsonResponse(403, { error: "CSRF inválido." });
      }
      return jsonResponse(201, { ok: true, user: { role: "guide" } });
    }
  });
  const res = await client.fetchOps("/api/ops/users", {
    method: "POST",
    json: { email: "adrian.fake@example.test", role: "guide" }
  });
  assert.equal(res.status, 201);
  const posts = calls.filter((call) => call.method === "POST");
  const mes = calls.filter((call) => call.url.endsWith("/api/ops/auth/me"));
  assert.equal(posts.length, 2);
  assert.equal(mes.length, 1);
  assert.equal(posts[0].header, "stale-token");
  assert.equal(posts[1].header, "fresh-token");
  assert.equal(JSON.parse(await res.text()).ok, true);
});

test("frontend fetchOps does not retry other 403s or successful writes", async () => {
  const forbidden = [];
  const denied = loadClient({
    getApiBase: () => "",
    readCookie: () => "token",
    fetch: async (url, init = {}) => {
      forbidden.push({ url: String(url), method: init.method || "GET" });
      return jsonResponse(403, { error: "No autorizado." });
    }
  });
  const deniedRes = await denied.fetchOps("/api/ops/users", { method: "POST", json: { role: "guide" } });
  assert.equal(deniedRes.status, 403);
  assert.equal(forbidden.length, 1);

  const created = [];
  const ok = loadClient({
    getApiBase: () => "http://127.0.0.1:8787",
    readCookie: () => "token",
    fetch: async (url, init = {}) => {
      created.push(String(url));
      return jsonResponse(201, { ok: true });
    }
  });
  const createdRes = await ok.fetchOps("/api/ops/users", { method: "POST", json: { role: "guide" } });
  assert.equal(createdRes.status, 201);
  assert.deepEqual(created, ["http://127.0.0.1:8787/api/ops/users"]);
});

test("frontend fetchOps retries CSRF at most once even if the second response is also 403", async () => {
  const posts = [];
  const client = loadClient({
    getApiBase: () => "",
    readCookie: () => "stale",
    fetch: async (url, init = {}) => {
      if (String(url).endsWith("/api/ops/auth/me")) return jsonResponse(200, { csrf: "still-stale" });
      posts.push(init.method || "GET");
      return jsonResponse(403, { error: "CSRF inválido." });
    }
  });
  const res = await client.fetchOps("/api/ops/notifications", { method: "POST", json: {} });
  assert.equal(res.status, 403);
  assert.equal(posts.length, 2);
});

test("frontend CSRF header prefers the cookie over a stale in-memory token", () => {
  const client = loadClient({
    getApiBase: () => "",
    readCookie: () => "cookie-token",
    fetch: async () => jsonResponse(200, {})
  });
  client.setMemoryToken("memory-token");
  assert.equal(client.getCsrf(), "cookie-token");
  assert.equal(client.apiHeaders()["X-CSRF-Token"], "cookie-token");
});
