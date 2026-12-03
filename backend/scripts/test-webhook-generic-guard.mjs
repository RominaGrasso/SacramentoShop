/**
 * Isolated webhook tests: generic path closed in PAYMENT_MODE=plexo; Plexo envelope and mock/Handy unchanged.
 * Spawns `node --import block-outbound-fetch.mjs server.js` (Render start is still `node server.js`).
 * No real Plexo/Handy/Resend calls; no real certificates.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(SCRIPT_DIR, "..");
const SERVER_FILE = path.join(BACKEND_DIR, "server.js");
const BLOCK_IMPORT = path.join(SCRIPT_DIR, "block-outbound-fetch.mjs");

const ROLE = process.env.WEBHOOK_GUARD_TEST_ROLE || "";

function log(msg) {
  // eslint-disable-next-line no-console
  console.log(`[webhook-guard${ROLE ? `:${ROLE}` : ""}] ${msg}`);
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

function storePath(dir) {
  return path.join(dir, "payment-links.json");
}

function readStore(dir) {
  const raw = fs.readFileSync(storePath(dir), "utf8");
  return JSON.parse(raw);
}

function writeStore(dir, items) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(storePath(dir), JSON.stringify(items, null, 2), "utf8");
}

function seedPayment(overrides = {}) {
  const now = new Date().toISOString();
  return {
    fingerprint: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    sessionId: "sess-existing-001",
    paymentUrl: "https://secure.plexo.com.uy/sess-existing-001",
    paymentStatus: "awaiting_payment",
    status: "active",
    amount: 80,
    currency: "USD",
    experience: "webhook-guard-test",
    createdAt: now,
    updatedAt: now,
    paymentAttempts: [],
    ...overrides
  };
}

function snapshot(items) {
  return JSON.stringify(items);
}

function postJson(port, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/payments/webhook",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload)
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
          resolve({ status: res.statusCode, json, text });
        });
      }
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function plexoEnvelope({ purchase, extraInner = {}, signature = "test-signature-not-from-plexo" }) {
  const inner = { ...extraInner };
  if (purchase) {
    inner.Transactions = { Purchase: purchase };
  }
  return {
    Signature: signature,
    Object: {
      Fingerprint: "0000000000000000000000000000000000000000",
      UTCUnixTimeExpiration: Date.now() + 60_000,
      Object: inner
    }
  };
}

function spawnServer({ mode, storeDir, port }) {
  const env = {
    ...process.env,
    PORT: String(port),
    PAYMENT_MODE: mode,
    PAYMENT_STORE_DIR: storeDir,
    PLEXO_PFX_PATH: "",
    PLEXO_PFX_BASE64: "",
    PLEXO_CERT_PASSWORD: "",
    PLEXO_CERT_FINGERPRINT: "",
    PLEXO_CLIENT_NAME: "",
    PLEXO_GATEWAY_URL: "",
    HANDY_CREATE_URL: "",
    HANDY_TOKEN: "",
    RESEND_API_KEY: "",
    NOTIFICATION_EMAIL: "",
    CORS_LOG_REJECTED: "0"
  };

  const child = spawn(
    process.execPath,
    ["--import", BLOCK_IMPORT, SERVER_FILE],
    {
      cwd: BACKEND_DIR,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    }
  );

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `server start timeout (mode=${mode})\nstdout:\n${stdout}\nstderr:\n${stderr}`
        )
      );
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
      reject(new Error(`server exited early code=${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });

  return { child, ready, getLogs: () => ({ stdout, stderr }) };
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null) return resolve();
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function runPlexoSuite() {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "sacramento-webhook-plexo-"));
  const payment = seedPayment();
  writeStore(storeDir, [payment]);
  const port = await getFreePort();
  const { child, ready } = spawnServer({ mode: "plexo", storeDir, port });

  try {
    await ready;
    log("server ready");

    const genericCases = [
      { name: "generic approved (existing sessionId)", status: "approved" },
      { name: "generic failed", status: "failed" },
      { name: "generic pending", status: "pending" }
    ];

    for (const c of genericCases) {
      const before = snapshot(readStore(storeDir));
      const res = await postJson(port, {
        sessionId: payment.sessionId,
        status: c.status
      });
      assert.equal(res.status, 404, `${c.name}: expected 404, got ${res.status} ${res.text}`);
      assert.equal(res.json?.error, "Not found.");
      assert.equal(snapshot(readStore(storeDir)), before, `${c.name}: store must not change`);
      log(`ok ${c.name} → 404, store unchanged`);
    }

    {
      const before = snapshot(readStore(storeDir));
      const res = await postJson(port, {
        session_id: payment.sessionId,
        payment_status: "approved"
      });
      assert.equal(res.status, 404, "alternate generic keys: expected 404");
      assert.equal(snapshot(readStore(storeDir)), before);
      log("ok generic alt keys → 404, store unchanged");
    }

    {
      const beforeItems = readStore(storeDir);
      const before = snapshot(beforeItems);
      const res = await postJson(
        port,
        plexoEnvelope({
          purchase: {
            Status: 0,
            TransactionCode: 0,
            ClientReferenceId: payment.fingerprint
          },
          extraInner: { TransactionId: payment.sessionId }
        })
      );
      assert.equal(res.status, 200, `plexo 0/0: expected 200, got ${res.status} ${res.text}`);
      assert.equal(res.json?.ok, true);
      assert.equal(res.json?.received, true);
      const after = readStore(storeDir);
      assert.notEqual(snapshot(after), before, "plexo 0/0 must update store");
      assert.equal(after[0].paymentStatus, "approved");
      assert.equal(after[0].status, "consumed");
      const lastAttempt = after[0].paymentAttempts?.at(-1);
      assert.equal(lastAttempt?.source, "webhook_plexo");
      log("ok plexo Purchase 0/0 → approved (unsigned ACK because test has no PFX)");
    }

    {
      writeStore(storeDir, [seedPayment({ paymentAttempts: [] })]);
      const res = await postJson(
        port,
        plexoEnvelope({
          purchase: {
            Status: 10,
            TransactionCode: 51,
            ClientReferenceId: payment.fingerprint,
            TransactionResultText: "Sin Disponible"
          },
          extraInner: { TransactionId: payment.sessionId }
        })
      );
      assert.equal(res.status, 200, `plexo denied: expected 200, got ${res.status} ${res.text}`);
      const after = readStore(storeDir);
      assert.equal(after[0].paymentStatus, "failed");
      assert.equal(after[0].status, "consumed");
      const lastAttempt = after[0].paymentAttempts?.at(-1);
      assert.equal(lastAttempt?.source, "webhook_plexo");
      log("ok plexo Purchase denied → failed");
    }

    {
      writeStore(storeDir, [seedPayment({ paymentAttempts: [] })]);
      const before = snapshot(readStore(storeDir));
      const res = await postJson(
        port,
        plexoEnvelope({
          extraInner: {
            Action: 1,
            TransactionId: payment.sessionId,
            PaymentInstrument: { Status: 0, Brand: "Visa" }
          }
        })
      );
      assert.equal(res.status, 200, `instrument-only: expected 200, got ${res.status} ${res.text}`);
      assert.equal(res.json?.ok, true);
      const after = readStore(storeDir);
      assert.equal(after[0].paymentStatus, "awaiting_payment");
      assert.equal(after[0].status, "active");
      assert.equal(after[0].paymentAttempts?.length || 0, 0);
      assert.equal(snapshot(after), before, "instrument-only must not confirm payment");
      log("ok instrument callback without Purchase → no confirmation");
    }

    {
      writeStore(storeDir, [seedPayment({ paymentAttempts: [] })]);
      const before = snapshot(readStore(storeDir));
      const body = plexoEnvelope({
        purchase: {
          Status: 0,
          TransactionCode: 0,
          ClientReferenceId: payment.fingerprint
        },
        extraInner: { TransactionId: payment.sessionId },
        signature: ""
      });
      delete body.Signature;
      const res = await postJson(port, body);
      assert.equal(res.status, 404, `missing Signature: expected 404, got ${res.status} ${res.text}`);
      assert.equal(snapshot(readStore(storeDir)), before, "missing Signature must not fall back to generic");
      log("ok Plexo-shaped body without Signature → 404, no generic fallback");
    }

    {
      writeStore(storeDir, [seedPayment({ paymentAttempts: [] })]);
      const before = snapshot(readStore(storeDir));
      const body = plexoEnvelope({
        purchase: {
          Status: 0,
          TransactionCode: 0,
          ClientReferenceId: payment.fingerprint
        },
        extraInner: { TransactionId: payment.sessionId }
      });
      delete body.Signature;
      body.sessionId = payment.sessionId;
      body.status = "approved";
      const res = await postJson(port, body);
      assert.equal(res.status, 404);
      assert.equal(snapshot(readStore(storeDir)), before);
      log("ok Object.Object without Signature plus generic fields → 404");
    }
  } finally {
    await stopServer(child);
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
}

async function runGenericModeSuite(mode) {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), `sacramento-webhook-${mode}-`));
  const payment = seedPayment({
    sessionId: "mock_guard_session",
    paymentUrl: "https://pago.handy.uy/details/?sessionId=mock_guard_session"
  });
  writeStore(storeDir, [payment]);
  const port = await getFreePort();
  const { child, ready } = spawnServer({ mode, storeDir, port });

  try {
    await ready;

    const resApproved = await postJson(port, {
      sessionId: payment.sessionId,
      status: "approved"
    });
    assert.equal(resApproved.status, 200, `${mode} generic approved: ${resApproved.text}`);
    assert.equal(resApproved.json?.ok, true);
    assert.equal(resApproved.json?.updated, true);
    const afterApproved = readStore(storeDir);
    assert.equal(afterApproved[0].paymentStatus, "approved");
    const last = afterApproved[0].paymentAttempts?.at(-1);
    assert.equal(last?.source, "webhook_generic");
    log(`ok ${mode} generic approved still updates store (webhook auth pending)`);

    writeStore(storeDir, [seedPayment({ sessionId: payment.sessionId, paymentUrl: payment.paymentUrl })]);
    const resMissing = await postJson(port, { sessionId: payment.sessionId });
    assert.equal(resMissing.status, 400);
    assert.equal(readStore(storeDir)[0].paymentStatus, "awaiting_payment");
    log(`ok ${mode} generic missing status → 400, store unchanged`);
  } finally {
    await stopServer(child);
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
}

async function runRole() {
  if (ROLE === "plexo") {
    await runPlexoSuite();
    return;
  }
  if (ROLE === "mock" || ROLE === "handy") {
    await runGenericModeSuite(ROLE);
    return;
  }
  throw new Error(`unknown WEBHOOK_GUARD_TEST_ROLE=${ROLE}`);
}

async function runAll() {
  const self = fileURLToPath(import.meta.url);
  const roles = ["plexo", "mock", "handy"];
  let failed = false;
  for (const role of roles) {
    log(`spawn role=${role}`);
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [self], {
        cwd: BACKEND_DIR,
        env: { ...process.env, WEBHOOK_GUARD_TEST_ROLE: role },
        stdio: "inherit"
      });
      child.on("error", reject);
      child.on("exit", (c) => resolve(c ?? 1));
    });
    if (code !== 0) {
      failed = true;
      log(`FAIL role=${role} exit=${code}`);
    }
  }
  if (failed) process.exit(1);
  log("all roles ok");
}

if (!ROLE) {
  await runAll();
} else {
  await runRole();
}
