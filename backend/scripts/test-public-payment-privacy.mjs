/**
 * Public payment PII minimization, ref-retry, logs, compatibility.
 * Spawns `node --import block-outbound-fetch.mjs server.js` (Render start remains `node server.js`).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildEmailBodies } from "../sendPaymentApprovedNotification.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(SCRIPT_DIR, "..");
const SERVER_FILE = path.join(BACKEND_DIR, "server.js");
const BLOCK_IMPORT = path.join(SCRIPT_DIR, "block-outbound-fetch.mjs");
const PAYMENT_PAGES = path.join(BACKEND_DIR, "..", "Home", "payment-pages.js");
const ORDERS_JS = path.join(BACKEND_DIR, "..", "Home", "orders.js");
const PAYMENTS_API_CONFIG = path.join(BACKEND_DIR, "..", "Home", "payments-api-config.js");

const PUBLIC_RESULT_KEYS = new Set(["ref", "found", "paymentStatus", "outcome", "updatedAt"]);
const FORBIDDEN_SUBSTR = [
  "orderPayload",
  "whatsappMessage",
  "payerEmail",
  "guestEmail",
  "paymentUrl",
  "sessionId",
  "Signature",
  "BEGIN PRIVATE",
  "PLEXO_CERT"
];

function log(msg) {
  // eslint-disable-next-line no-console
  console.log(`[payment-privacy] ${msg}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

function request(port, { method, path: urlPath, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? "" : JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: {
          "Content-Type": "application/json",
          ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json, text, headers: res.headers });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function spawnServer({ storeDir, port, extraEnv = {} }) {
  let stdout = "";
  let stderr = "";
  const child = spawn(process.execPath, ["--import", BLOCK_IMPORT, SERVER_FILE], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      PAYMENT_MODE: "mock",
      PAYMENT_STORE_DIR: storeDir,
      PAYMENT_DEBUG_LOG: "true",
      PLEXO_PFX_PATH: "",
      PLEXO_PFX_BASE64: "",
      PLEXO_CERT_PASSWORD: "",
      PLEXO_GATEWAY_URL: "",
      HANDY_TOKEN: "",
      HANDY_CREATE_URL: "",
      RESEND_API_KEY: "",
      NOTIFICATION_EMAIL: "",
      CORS_LOG_REJECTED: "0",
      ...extraEnv
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (c) => {
    stdout += c;
  });
  child.stderr.on("data", (c) => {
    stderr += c;
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server timeout\n${stdout}\n${stderr}`));
    }, 15000);
    const onOut = (chunk) => {
      if (String(chunk).includes("Payments backend listening")) {
        clearTimeout(timer);
        child.stdout.off("data", onOut);
        resolve();
      }
    };
    child.stdout.on("data", onOut);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exit ${code}\n${stdout}\n${stderr}`));
    });
  });
  return {
    child,
    ready,
    logs: () => `${stdout}\n${stderr}`
  };
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null) return resolve();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

function assertNoForbidden(text, label) {
  const hay = String(text);
  for (const needle of FORBIDDEN_SUBSTR) {
    assert.equal(hay.includes(needle), false, `${label} must not contain ${needle}`);
  }
}

function assertPublicResultShape(json) {
  assert.ok(json && typeof json === "object");
  for (const key of Object.keys(json)) {
    assert.ok(PUBLIC_RESULT_KEYS.has(key), `unexpected public result key: ${key}`);
  }
}

function assertNoStore(headers) {
  const cc = String(headers["cache-control"] || "").toLowerCase();
  assert.match(cc, /no-store/);
}

async function main() {
  const pagesSrc = fs.readFileSync(PAYMENT_PAGES, "utf8");
  assert.match(pagesSrc, /ref:\s*refValue/);
  assert.match(pagesSrc, /const FETCH_TIMEOUT_MS = 15000/);
  assert.match(pagesSrc, /kind === "ambiguous"/);
  assert.match(pagesSrc, /res.status === 429/);
  assert.equal(pagesSrc.includes("orderPayload: data.orderPayload"), false);
  assert.equal(pagesSrc.includes('window.location.href = "index.html"'), false);
  log("ok payment-pages.js retries by ref only; 15s timeout; stay on 429/ambiguous");

  const ordersSrc = fs.readFileSync(ORDERS_JS, "utf8");
  assert.match(ordersSrc, /const RESOLVE_FETCH_TIMEOUT_MS = 15000/);
  assert.match(ordersSrc, /const RESOLVE_FLOW_TIMEOUT_MS = 20000/);
  assert.equal(ordersSrc.includes("RESOLVE_MAX_ATTEMPTS"), false);
  assert.match(ordersSrc, /candidates = candidates.filter\(\(url\) => !\/onrender/);
  assert.match(ordersSrc, /outcome: "ambiguous"/);
  log("ok orders.js 15s fetch / 20s flow, no auto-retry, no Render fallback on localhost");

  const configSrc = fs.readFileSync(PAYMENTS_API_CONFIG, "utf8");
  assert.match(configSrc, /const PRODUCTION_BASE = "https:\/\/sacramento-payments-test\.onrender\.com"/);
  assert.match(configSrc, /isLoopbackPaymentsBase/);
  assert.match(configSrc, /isProductionRenderBase/);

  function evalPaymentsApi({ hostname, protocol, origin, override, fetches }) {
    const fetchLog = fetches || [];
    const sandbox = {
      URL,
      fetch: async (input) => {
        fetchLog.push(String(input));
        throw new Error("NO_NETWORK");
      },
      AbortController,
      setTimeout,
      clearTimeout
    };
    sandbox.window = {
      location: { hostname, protocol, origin },
      SACRAMENTO_PAYMENTS_API_BASE: override,
      sessionStorage: {
        getItem: () => "1",
        setItem: () => {}
      },
      fetch: sandbox.fetch,
      AbortController,
      setTimeout,
      clearTimeout
    };
    sandbox.window.window = sandbox.window;
    sandbox.globalThis = sandbox.window;
    sandbox.global = sandbox.window;
    vm.runInNewContext(fs.readFileSync(PAYMENTS_API_CONFIG, "utf8"), sandbox);
    return { api: sandbox.window.SacramentoPaymentsApi, fetchLog };
  }

  const prodFetches = [];
  const prod = evalPaymentsApi({
    hostname: "sacraadventures.com",
    protocol: "https:",
    origin: "https://sacraadventures.com",
    fetches: prodFetches
  });
  assert.equal(prod.api.resolvePaymentsApiBase(), "https://sacramento-payments-test.onrender.com");
  const prodCandidates = prod.api.buildResolveEndpointCandidates("/api/payments/resolve");
  assert.ok(prodCandidates.includes("https://sacramento-payments-test.onrender.com/api/payments/resolve"));
  assert.equal(prodFetches.some((u) => /onrender\.com/i.test(u)), false);
  log("ok production resolve base and candidates unchanged (no real network)");

  const local = evalPaymentsApi({
    hostname: "127.0.0.1",
    protocol: "http:",
    origin: "http://127.0.0.1:14173"
  });
  assert.equal(local.api.resolvePaymentsApiBase(), "http://127.0.0.1:8787");
  const localCandidates = local.api.buildResolveEndpointCandidates("/api/payments/resolve");
  assert.equal(localCandidates.some((u) => /onrender\.com/i.test(u)), false);
  log("ok localhost/127.0.0.1 candidates omit Render");

  const blockedOverride = evalPaymentsApi({
    hostname: "localhost",
    protocol: "http:",
    origin: "http://localhost:14173",
    override: "https://sacramento-payments-test.onrender.com"
  });
  assert.equal(blockedOverride.api.resolvePaymentsApiBase(), "http://localhost:8787");
  assert.equal(
    blockedOverride.api.buildResolveEndpointCandidates("/api/payments/resolve").some((u) => /onrender\.com/i.test(u)),
    false
  );
  log("ok localhost override to production Render is ignored");

  const validOverride = evalPaymentsApi({
    hostname: "127.0.0.1",
    protocol: "http:",
    origin: "http://127.0.0.1:14173",
    override: "http://127.0.0.1:18787"
  });
  assert.equal(validOverride.api.resolvePaymentsApiBase(), "http://127.0.0.1:18787");
  assert.ok(
    validOverride.api.buildResolveEndpointCandidates("/api/payments/resolve").some((u) => u.includes("127.0.0.1:18787"))
  );
  log("ok loopback override is accepted for local/Playwright");

  const serverSrc = fs.readFileSync(SERVER_FILE, "utf8");
  assert.match(serverSrc, /CHECKOUT_GATEWAY_TIMEOUT_MS = 12_000/);
  assert.match(serverSrc, /checkoutGatewayAbortSignal/);
  assert.match(serverSrc, /} finally \{\s*if \(retryGate\) retryGate\.finish\(true\);/s);
  assert.match(serverSrc, /code: "CHECKOUT_AMBIGUOUS"/);
  log("ok backend 12s gateway timeout, finally retryGate, ambiguous code");

  const email = buildEmailBodies(
    {
      experience: "Horseback",
      people: 2,
      amount: 80,
      currency: "USD",
      fingerprint: "a".repeat(64),
      sessionId: "sess-mail",
      orderPayload: {
        whatsappMessage: "Hello! Jane Doe, 2 guests, 12 May, jane@example.com"
      }
    },
    { payer: { name: "Jane Doe", email: "jane@example.com" } }
  );
  assert.match(email.text, /Jane Doe/);
  assert.match(email.text, /jane@example.com/);
  assert.match(email.text, /12 May/);
  log("ok confirmation email still built from store orderPayload");

  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "sacramento-privacy-"));
  const port = await getFreePort();
  const { child, ready, logs } = spawnServer({ storeDir, port });
  try {
    await ready;

    const booking = {
      experience: "Horseback",
      amount: 80,
      currency: "USD",
      people: 2,
      orderPayload: {
        whatsappMessage: "Secret guest Ana Perez +59899000000 ana@example.com 12 May"
      }
    };
    const created = await request(port, { method: "POST", path: "/api/payments/resolve", body: booking });
    assert.equal(created.status, 200, created.text);
    assert.ok(created.json.paymentUrl);
    assert.ok(created.json.sessionId);
    assert.match(created.json.fingerprint, /^[a-f0-9]{64}$/i);
    assertNoStore(created.headers);
    const fp = created.json.fingerprint;
    log("ok initial resolve still returns paymentUrl/sessionId (WhatsApp/orders.js)");

    const reused = await request(port, { method: "POST", path: "/api/payments/resolve", body: booking });
    assert.equal(reused.json.reused, true);
    assert.equal(reused.json.fingerprint, fp);
    log("ok link reuse unchanged");

    const result = await request(port, {
      method: "GET",
      path: `/api/payments/result?ref=${fp}`
    });
    assert.equal(result.status, 200);
    assert.equal(result.json.found, true);
    assert.equal(result.json.outcome, "pending");
    assert.equal(result.json.paymentStatus, "awaiting_payment");
    assertPublicResultShape(result.json);
    assertNoForbidden(result.text, "GET /result");
    assertNoStore(result.headers);
    log("ok GET /result allowlist, no PII");

    const badRef = await request(port, { method: "GET", path: "/api/payments/result?ref=not-a-fingerprint" });
    assert.equal(badRef.status, 400);
    assertNoForbidden(badRef.text, "invalid GET /result");
    log("ok invalid ref rejected");

    const missing = await request(port, { method: "GET", path: `/api/payments/result?ref=${"b".repeat(64)}` });
    assert.equal(missing.status, 200);
    assert.equal(missing.json.found, false);
    assert.equal(missing.json.outcome, "pending");
    assertPublicResultShape(missing.json);
    log("ok unknown ref is pending without PII (cancel/pending UX)");

    const oldFrontendRetry = await request(port, {
      method: "POST",
      path: "/api/payments/resolve",
      body: {
        forceNewAttempt: true,
        retryReason: "user_retry",
        experience: result.json.experience,
        amount: result.json.amount
      }
    });
    assert.equal(oldFrontendRetry.status, 400);
    log("ok old payment-pages retry (no amount on public result) fails closed");

    const manipulated = await request(port, {
      method: "POST",
      path: "/api/payments/resolve",
      body: {
        ref: fp,
        forceNewAttempt: true,
        retryReason: "user_retry",
        amount: 1,
        currency: "UYU",
        experience: "Hacked",
        people: 99,
        orderPayload: { whatsappMessage: "attacker" }
      }
    });
    assert.equal(manipulated.status, 200, manipulated.text);
    assert.equal(manipulated.json.fingerprint, fp);
    assert.equal(manipulated.json.forceNewAttempt, true);
    assert.equal(manipulated.json.reused, false);
    const storeAfter = JSON.parse(fs.readFileSync(path.join(storeDir, "payment-links.json"), "utf8"));
    const latest = storeAfter
      .filter((x) => x.fingerprint === fp)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    assert.equal(latest.amount, 80);
    assert.equal(latest.currency, "USD");
    assert.equal(latest.experience, "Horseback");
    assert.equal(latest.people, 2);
    assert.match(JSON.stringify(latest.orderPayload), /Ana Perez/);
    assert.equal(JSON.stringify(latest.orderPayload).includes("attacker"), false);
    log("ok ref retry ignores client amount/currency/experience/people/orderPayload");

    const unknownRetry = await request(port, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ref: "c".repeat(64), forceNewAttempt: true }
    });
    assert.equal(unknownRetry.status, 404);
    log("ok nonexistent ref does not create an order");

    const invalidRetry = await request(port, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ref: "short", forceNewAttempt: true, amount: 80, experience: "Horseback" }
    });
    assert.equal(invalidRetry.status, 400);
    log("ok malformed ref rejected");

    const booking2 = {
      experience: "Walk",
      amount: 40,
      currency: "USD",
      people: 1,
      orderPayload: { whatsappMessage: "second" }
    };
    const created2 = await request(port, { method: "POST", path: "/api/payments/resolve", body: booking2 });
    const fp2 = created2.json.fingerprint;
    const [p1, p2] = await Promise.all([
      request(port, {
        method: "POST",
        path: "/api/payments/resolve",
        body: { ref: fp2, forceNewAttempt: true, retryReason: "user_retry" }
      }),
      request(port, {
        method: "POST",
        path: "/api/payments/resolve",
        body: { ref: fp2, forceNewAttempt: true, retryReason: "user_retry" }
      })
    ]);
    const statuses = [p1.status, p2.status].sort();
    assert.ok(statuses.includes(200) && statuses.includes(429), `expected 200+429, got ${statuses}`);
    const dup = await request(port, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ref: fp2, forceNewAttempt: true, retryReason: "user_retry" }
    });
    assert.equal(dup.status, 429);
    log("ok simultaneous and repeated ref retries rate-limited");

    const approvedBody = {
      experience: "ApprovedExp",
      amount: 10,
      currency: "USD",
      people: 1,
      orderPayload: { note: "approved-row" }
    };
    const created3 = await request(port, { method: "POST", path: "/api/payments/resolve", body: approvedBody });
    const fp3 = created3.json.fingerprint;
    const items = JSON.parse(fs.readFileSync(path.join(storeDir, "payment-links.json"), "utf8"));
    const idx = items.findIndex((x) => x.fingerprint === fp3);
    items[idx].paymentStatus = "approved";
    items[idx].status = "consumed";
    fs.writeFileSync(path.join(storeDir, "payment-links.json"), JSON.stringify(items, null, 2));
    const blocked = await request(port, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ref: fp3, forceNewAttempt: true, retryReason: "user_retry" }
    });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.json.alreadyApproved, true);
    log("ok approved payment cannot be retried");

    const failedStatus = await request(port, { method: "GET", path: `/api/payments/result?ref=${fp3}` });
    assert.equal(failedStatus.json.outcome, "success");
    log("ok approved maps to success outcome");

    const webhookGeneric = await request(port, {
      method: "POST",
      path: "/api/payments/webhook",
      body: { sessionId: created.json.sessionId, status: "approved" }
    });
    assert.equal(webhookGeneric.status, 200);
    log("ok mock generic webhook still accepted (phase A plexo-only close)");

    const out = logs();
    assert.equal(out.includes("Ana Perez"), false, "logs must not contain orderPayload PII");
    assert.equal(out.includes("ana@example.com"), false);
    assert.equal(out.includes("raw snapshot"), false);
    assert.equal(/Signature["']?\s*:/.test(out), false);
    assert.equal(out.includes(fp), false, "logs must not contain full fingerprint");
    log("ok logs sanitized even with PAYMENT_DEBUG_LOG=true");

    const upsertCase = {
      experience: "UpsertCheck",
      amount: 40,
      currency: "USD",
      people: 1,
      orderPayload: { note: "upsert-verify" }
    };
    const createdUpsert = await request(port, { method: "POST", path: "/api/payments/resolve", body: upsertCase });
    const fpUpsert = createdUpsert.json.fingerprint;
    const sessionUpsert = createdUpsert.json.sessionId;
    const upsertItems = JSON.parse(fs.readFileSync(path.join(storeDir, "payment-links.json"), "utf8"));
    const upsertIdx = upsertItems.findIndex((x) => x.fingerprint === fpUpsert);
    upsertItems[upsertIdx].paymentStatus = "approved";
    upsertItems[upsertIdx].status = "consumed";
    fs.writeFileSync(path.join(storeDir, "payment-links.json"), JSON.stringify(upsertItems, null, 2));
    const afterApproved = await request(port, { method: "POST", path: "/api/payments/resolve", body: upsertCase });
    assert.equal(afterApproved.status, 200, afterApproved.text);
    const storeDup = JSON.parse(fs.readFileSync(path.join(storeDir, "payment-links.json"), "utf8"));
    const sameSession = storeDup.filter((x) => x.sessionId === sessionUpsert);
    assert.ok(sameSession.length >= 1);
    const logAfter = logs();
    const mockSessionStable = sessionUpsert === afterApproved.json.sessionId;
    if (mockSessionStable && logAfter.includes("upsertLink verification failed")) {
      log("documented: mock sessionId is fingerprint-derived; getPaymentBySessionId hits the consumed row (not hidden)");
    } else if (!mockSessionStable) {
      log("ok new sessionId after consumed row; upsert verification not applicable");
    } else {
      log("ok upsert verification did not warn for this mock sequence");
    }
  } finally {
    await stopServer(child);
    fs.rmSync(storeDir, { recursive: true, force: true });
  }

  const timeoutStore = fs.mkdtempSync(path.join(os.tmpdir(), "sacramento-timeout-"));
  fs.writeFileSync(path.join(timeoutStore, "payment-links.json"), "[]");
  const timeoutPort = await getFreePort();
  const timeoutSrv = spawnServer({
    storeDir: timeoutStore,
    port: timeoutPort,
    extraEnv: { PAYMENT_TEST_FORCE_CHECKOUT_ERROR: "timeout" }
  });
  try {
    await timeoutSrv.ready;
    const timed = await request(timeoutPort, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { experience: "Horseback", amount: 40, currency: "USD", people: 1 }
    });
    assert.equal(timed.status, 504, timed.text);
    assert.equal(timed.json.code, "CHECKOUT_AMBIGUOUS");
    assert.equal(timed.json.detail, undefined);
    const afterTimeout = JSON.parse(fs.readFileSync(path.join(timeoutStore, "payment-links.json"), "utf8"));
    assert.equal(afterTimeout.length, 0);
    log("ok timeout is CHECKOUT_AMBIGUOUS 504 and does not write store");

    const retryBody = {
      experience: "Horseback",
      amount: 40,
      currency: "USD",
      people: 1,
      forceNewAttempt: true,
      retryReason: "user_retry"
    };
    const seeded = [
      {
        fingerprint: "d".repeat(64),
        experience: "Horseback",
        amount: 40,
        currency: "USD",
        people: 1,
        sessionId: "keep-me",
        paymentUrl: "https://secure.plexo.com.uy/checkout/keep-me",
        status: "active",
        paymentStatus: "awaiting_payment",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86400000).toISOString()
      }
    ];
    fs.writeFileSync(path.join(timeoutStore, "payment-links.json"), JSON.stringify(seeded, null, 2));
    const ambiguousRetry = await request(timeoutPort, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ref: "d".repeat(64), forceNewAttempt: true, retryReason: "user_retry" }
    });
    assert.equal(ambiguousRetry.status, 504);
    const storeKept = JSON.parse(fs.readFileSync(path.join(timeoutStore, "payment-links.json"), "utf8"));
    assert.equal(storeKept[0].sessionId, "keep-me");
    log("ok ambiguous retry does not overwrite prior session");

    const second = await request(timeoutPort, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ref: "d".repeat(64), forceNewAttempt: true, retryReason: "user_retry" }
    });
    assert.equal(second.status, 429);
    log("ok retryGate released (interval 429, not stuck inFlight)");

    await new Promise((r) => setTimeout(r, 8200));
    const third = await request(timeoutPort, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { ...retryBody, ref: "d".repeat(64) }
    });
    assert.equal(third.status, 504, third.text);
    log("ok lock released after timeout; later attempt is another 504 not hung inFlight");
  } finally {
    await stopServer(timeoutSrv.child);
    fs.rmSync(timeoutStore, { recursive: true, force: true });
  }

  const rejectStore = fs.mkdtempSync(path.join(os.tmpdir(), "sacramento-reject-"));
  fs.writeFileSync(path.join(rejectStore, "payment-links.json"), "[]");
  const rejectPort = await getFreePort();
  const rejectSrv = spawnServer({
    storeDir: rejectStore,
    port: rejectPort,
    extraEnv: { PAYMENT_TEST_FORCE_CHECKOUT_ERROR: "rejected" }
  });
  try {
    await rejectSrv.ready;
    const rejected = await request(rejectPort, {
      method: "POST",
      path: "/api/payments/resolve",
      body: { experience: "Horseback", amount: 40, currency: "USD", people: 1 }
    });
    assert.equal(rejected.status, 400, rejected.text);
    assert.equal(rejected.json.code, "CHECKOUT_REJECTED");
    log("ok explicit gateway reject is CHECKOUT_REJECTED 400, not ambiguous");
  } finally {
    await stopServer(rejectSrv.child);
    fs.rmSync(rejectStore, { recursive: true, force: true });
  }
}

await main();
log("all privacy tests ok");
