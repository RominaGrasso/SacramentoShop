import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import express from "express";
import { useIsolatedOpsDatabase } from "./test-database.mjs";
import { applyOpsMigrations } from "./migrate.js";
import { getOpsPool } from "./db.js";
import { hashPassword } from "./passwords.js";
import { createOpsRouter } from "./router.js";
import { cookiesMiddleware } from "./parse-cookies.js";
import { CSRF_COOKIE, SID_COOKIE } from "./cookie-config.js";
import { hashToken } from "./token-crypto.js";
import { requirePaymentsAdmin } from "./payments-admin-auth.js";
import { randomToken } from "./token-crypto.js";
import { rateLimitConfig } from "./auth-rate-limit.js";

const ORIGIN = "http://127.0.0.1:4173";
const hasDb = useIsolatedOpsDatabase();

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function parseSetCookies(res) {
  const raw = res.headers.getSetCookie?.() || res.headers.get("set-cookie") || [];
  const list = Array.isArray(raw) ? raw : [raw];
  const map = {};
  for (const line of list.filter(Boolean)) {
    const [pair] = line.split(";");
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    map[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return { map, list };
}

async function jsonFetch(url, { method = "GET", headers = {}, body, cookies } = {}) {
  const cookieHeader = cookies
    ? Object.entries(cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ")
    : "";
  const res = await fetch(url, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  const parsed = parseSetCookies(res);
  return { status: res.status, data, cookies: parsed.map, setCookie: parsed.list, headers: res.headers };
}

test("auth integration (postgres)", { skip: !hasDb }, async (t) => {
  await applyOpsMigrations();
  const pool = getOpsPool();
  assert.ok(pool);

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use(cookiesMiddleware);
  app.use("/api/ops", createOpsRouter());
  app.get("/api/payments/admin/payments", (req, res, next) => {
    Promise.resolve(
      requirePaymentsAdmin(req, res, next, {
        verifyAdminToken: (token) => (token === "legacy-ok" ? { sub: "sacramento-admin" } : null),
        legacyJwtEnabled: true
      })
    ).catch(next);
  }, (req, res) => {
    res.json({ ok: true, items: [], auth: req.admin?.auth || null });
  });
  const { server, url } = await listen(app);
  t.after(() => server.close());

  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const adminEmail = `admin.${suffix}@example.test`;
  const opsEmail = `ops.${suffix}@example.test`;
  const guideEmail = `guide.${suffix}@example.test`;
  const disabledEmail = `off.${suffix}@example.test`;
  const password = "fake-password-12";
  const passwordHash = await hashPassword(password);

  await pool.query(
    `INSERT INTO ops.users (email, password_hash, role, is_active, display_name)
     VALUES
       ($1, $5, 'admin', true, 'Fake admin'),
       ($2, $5, 'operations', true, 'Fake ops'),
       ($3, $5, 'guide', true, 'Fake guide'),
       ($4, $5, 'finance', false, 'Fake off')`,
    [adminEmail, opsEmail, guideEmail, disabledEmail, passwordHash]
  );

  await t.test("unknown user and bad password share the same message", async () => {
    const a = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: `nobody.${suffix}@example.test`, password }
    });
    const b = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password: "wrong-password-12" }
    });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.data.error, b.data.error);
    assert.equal(a.data.error, "Credenciales inválidas.");
  });

  await t.test("disabled user cannot login", async () => {
    const res = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: disabledEmail, password }
    });
    assert.equal(res.status, 401);
    assert.equal(res.data.error, "Credenciales inválidas.");
  });

  await t.test("login sets host-only HttpOnly session cookie and hashed server-side", async () => {
    const res = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.role, "admin");
    assert.equal(res.data.user.roleLabel, "Administrador");
    assert.equal(res.data.user.firstName, "Fake");
    assert.equal(res.data.user.lastName, "admin");
    assert.equal(res.data.user.fullName, "Fake admin");
    assert.ok(res.cookies[SID_COOKIE]);
    const sidLine = res.setCookie.find((c) => c.startsWith(`${SID_COOKIE}=`));
    assert.match(sidLine, /HttpOnly/i);
    assert.match(sidLine, /SameSite=Lax/i);
    assert.equal(/Domain=/i.test(sidLine), false);
    const stored = await pool.query(
      `SELECT token_hash FROM ops.sessions s JOIN ops.users u ON u.id = s.user_id WHERE u.email = $1 AND revoked_at IS NULL`,
      [adminEmail]
    );
    assert.ok(stored.rows[0]);
    assert.notEqual(stored.rows[0].token_hash, res.cookies[SID_COOKIE]);
    assert.equal(stored.rows[0].token_hash.length, 64);
  });

  let adminCookies;
  await t.test("CSRF required on mutations; Origin rejected if missing", async () => {
    const login = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    adminCookies = login.cookies;
    const noCsrf = await jsonFetch(`${url}/api/ops/auth/logout`, {
      method: "POST",
      cookies: adminCookies,
      body: {}
    });
    assert.equal(noCsrf.status, 403);

    const noOrigin = await fetch(`${url}/api/ops/auth/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: Object.entries(adminCookies)
          .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
          .join("; "),
        "X-CSRF-Token": adminCookies.sacramento_ops_csrf
      },
      body: "{}"
    });
    assert.equal(noOrigin.status, 403);

    const ok = await jsonFetch(`${url}/api/ops/auth/logout`, {
      method: "POST",
      cookies: adminCookies,
      headers: { "X-CSRF-Token": adminCookies.sacramento_ops_csrf },
      body: {}
    });
    assert.equal(ok.status, 200);
  });

  await t.test("session expired by idle last_seen_at", async () => {
    const login = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    await pool.query(
      `UPDATE ops.sessions SET last_seen_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [hashToken(login.cookies[SID_COOKIE])]
    );
    const me = await jsonFetch(`${url}/api/ops/auth/me`, { cookies: login.cookies });
    assert.equal(me.status, 401);
  });

  await t.test("stale CSRF after rotation cannot save a guide; refreshed token can", async () => {
    const login = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    const staleCsrf = login.cookies[CSRF_COOKIE];
    await pool.query(
      `UPDATE ops.sessions SET last_seen_at = now() - interval '11 minutes'
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [hashToken(login.cookies[SID_COOKIE])]
    );
    const listed = await jsonFetch(`${url}/api/ops/people/guides`, { cookies: login.cookies });
    assert.equal(listed.status, 200);
    const rotatedCsrf = listed.headers.get("X-CSRF-Token") || listed.cookies[CSRF_COOKIE];
    assert.ok(rotatedCsrf);
    assert.notEqual(rotatedCsrf, staleCsrf);
    const denied = await jsonFetch(`${url}/api/ops/people/guides`, {
      method: "POST",
      cookies: { ...login.cookies, ...listed.cookies },
      headers: { "X-CSRF-Token": staleCsrf },
      body: { firstName: "Nela", lastName: "Csrf", languages: ["es"], isActive: true }
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error, "CSRF inválido.");
    const sessionCookies = { ...login.cookies, ...listed.cookies, [CSRF_COOKIE]: rotatedCsrf };
    const saved = await jsonFetch(`${url}/api/ops/people/guides`, {
      method: "POST",
      cookies: sessionCookies,
      headers: { "X-CSRF-Token": rotatedCsrf },
      body: { firstName: "Nela", lastName: "Csrf", languages: ["es", "en", "pt"], isActive: true, activityIds: [] }
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.data));
    assert.deepEqual([...(saved.data.item.languages || [])].sort(), ["en", "es", "pt"]);
    const patched = await jsonFetch(`${url}/api/ops/people/guides/${saved.data.item.id}`, {
      method: "PATCH",
      cookies: sessionCookies,
      headers: { "X-CSRF-Token": rotatedCsrf },
      body: { languages: ["es", "en"] }
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    assert.deepEqual([...(patched.data.item.languages || [])].sort(), ["en", "es"]);
  });

  await t.test("operations cannot create an admin", async () => {
    const login = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: opsEmail, password }
    });
    const res = await jsonFetch(`${url}/api/ops/users`, {
      method: "POST",
      cookies: login.cookies,
      headers: { "X-CSRF-Token": login.cookies.sacramento_ops_csrf },
      body: { email: `newadmin.${suffix}@example.test`, role: "admin" }
    });
    assert.equal(res.status, 400);
  });

  await t.test("guide is isolated from users and is not enumerated as a unique login error", async () => {
    const login = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: guideEmail, password }
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.role, "guide");
    const users = await jsonFetch(`${url}/api/ops/users`, { cookies: login.cookies });
    assert.equal(users.status, 403);
  });

  await t.test("password change revokes sessions", async () => {
    const login = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: opsEmail, password }
    });
    const changed = await jsonFetch(`${url}/api/ops/auth/change-password`, {
      method: "POST",
      cookies: login.cookies,
      headers: { "X-CSRF-Token": login.cookies.sacramento_ops_csrf },
      body: { currentPassword: password, password: "fake-password-99" }
    });
    assert.equal(changed.status, 200);
    const me = await jsonFetch(`${url}/api/ops/auth/me`, { cookies: login.cookies });
    assert.equal(me.status, 401);
    await pool.query(`UPDATE ops.users SET password_hash = $2 WHERE email = $1`, [opsEmail, passwordHash]);
  });

  await t.test("deactivate revokes sessions", async () => {
    const adminLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    const targetLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: guideEmail, password }
    });
    const guideRow = await pool.query(`SELECT id FROM ops.users WHERE email = $1`, [guideEmail]);
    const patched = await jsonFetch(`${url}/api/ops/users/${guideRow.rows[0].id}`, {
      method: "PATCH",
      cookies: adminLogin.cookies,
      headers: { "X-CSRF-Token": adminLogin.cookies.sacramento_ops_csrf },
      body: { isActive: false }
    });
    assert.equal(patched.status, 200);
    const me = await jsonFetch(`${url}/api/ops/auth/me`, { cookies: targetLogin.cookies });
    assert.equal(me.status, 401);
    await pool.query(`UPDATE ops.users SET is_active = true, disabled_at = NULL WHERE email = $1`, [guideEmail]);
  });

  await t.test("rate limit is persisted and not permanent", async () => {
    await pool.query(`DELETE FROM ops.auth_attempts WHERE created_at > now() - interval '20 minutes'`);
    const email = `rate.${suffix}@example.test`;
    for (let i = 0; i < 8; i += 1) {
      await jsonFetch(`${url}/api/ops/auth/login`, {
        method: "POST",
        body: { email, password: "wrong-password-12" }
      });
    }
    const blocked = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email, password: "wrong-password-12" }
    });
    assert.equal(blocked.status, 429);
    assert.match(String(blocked.data.error), /minutos/i);
    await pool.query(`DELETE FROM ops.auth_attempts WHERE email_norm = $1`, [email]);
    const again = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email, password: "wrong-password-12" }
    });
    assert.equal(again.status, 401);
  });

  await t.test("forgot is generic whether or not the account exists", async () => {
    const previousFetch = globalThis.fetch;
    const prevReturn = process.env.OPS_RETURN_RESET_URL;
    delete process.env.OPS_RETURN_RESET_URL;
    let resendCalls = 0;
    globalThis.fetch = async (input, init) => {
      const href = typeof input === "string" ? input : String(input?.url || "");
      if (href.includes("api.resend.com")) {
        resendCalls += 1;
        throw new Error("no debe enviarse correo en pruebas");
      }
      return previousFetch(input, init);
    };
    try {
      const a = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email: adminEmail }
      });
      const b = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email: `missing.${suffix}@example.test` }
      });
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.equal(a.data.ok, true);
      assert.equal(b.data.ok, true);
      assert.equal(a.data.resetUrl, undefined);
      assert.equal(b.data.resetUrl, undefined);
      assert.equal(resendCalls, 0);
    } finally {
      globalThis.fetch = previousFetch;
      if (prevReturn == null) delete process.env.OPS_RETURN_RESET_URL;
      else process.env.OPS_RETURN_RESET_URL = prevReturn;
    }
  });

  await t.test("reset tokens expire and are single-use; invites stay mocked", async () => {
    const prev = process.env.OPS_RETURN_RESET_URL;
    process.env.OPS_RETURN_RESET_URL = "1";
    try {
      const forgot = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email: adminEmail }
      });
      assert.equal(forgot.status, 200);
      assert.ok(forgot.data.resetUrl);
      const token = new URL(forgot.data.resetUrl).searchParams.get("token");
      const first = await jsonFetch(`${url}/api/ops/auth/reset`, {
        method: "POST",
        body: { token, password: "fake-password-12" }
      });
      assert.equal(first.status, 200);
      assert.equal(first.data.role, "admin");
      const second = await jsonFetch(`${url}/api/ops/auth/reset`, {
        method: "POST",
        body: { token, password: "fake-password-12" }
      });
      assert.equal(second.status, 400);
      const expiredToken = randomToken(32);
      await pool.query(
        `INSERT INTO ops.password_reset_tokens (user_id, token_hash, expires_at)
         SELECT id, $2, now() - interval '1 minute' FROM ops.users WHERE email = $1`,
        [adminEmail, hashToken(expiredToken)]
      );
      const expired = await jsonFetch(`${url}/api/ops/auth/reset`, {
        method: "POST",
        body: { token: expiredToken, password: "fake-password-12" }
      });
      assert.equal(expired.status, 400);
    } finally {
      if (prev == null) delete process.env.OPS_RETURN_RESET_URL;
      else process.env.OPS_RETURN_RESET_URL = prev;
    }
  });

  await t.test("forgot reset revokes prior sessions and never calls Resend in tests", async () => {
    const previousFetch = globalThis.fetch;
    let resendCalls = 0;
    globalThis.fetch = async (input, init) => {
      const href = typeof input === "string" ? input : String(input?.url || "");
      if (href.includes("api.resend.com")) {
        resendCalls += 1;
        throw new Error("no debe enviarse correo en pruebas");
      }
      return previousFetch(input, init);
    };
    const prev = process.env.OPS_RETURN_RESET_URL;
    process.env.OPS_RETURN_RESET_URL = "1";
    const resetEmail = `reset.${suffix}@example.test`;
    await pool.query(
      `INSERT INTO ops.users (email, password_hash, role, is_active, display_name, first_name)
       VALUES ($1, $2, 'guide', true, 'Guía reset', 'Nela')`,
      [resetEmail, passwordHash]
    );
    try {
      const login = await jsonFetch(`${url}/api/ops/auth/login`, {
        method: "POST",
        body: { email: resetEmail, password }
      });
      assert.equal(login.status, 200);
      const forgot = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email: resetEmail }
      });
      assert.equal(forgot.status, 200);
      assert.equal(forgot.data.ok, true);
      assert.ok(forgot.data.resetUrl);
      assert.equal(resendCalls, 0);
      const token = new URL(forgot.data.resetUrl).searchParams.get("token");
      const nextPassword = "fake-password-99";
      const reset = await jsonFetch(`${url}/api/ops/auth/reset`, {
        method: "POST",
        body: { token, password: nextPassword }
      });
      assert.equal(reset.status, 200);
      assert.equal(reset.data.role, "guide");
      const stale = await jsonFetch(`${url}/api/ops/auth/me`, { cookies: login.cookies });
      assert.equal(stale.status, 401);
      const oldLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
        method: "POST",
        body: { email: resetEmail, password }
      });
      assert.equal(oldLogin.status, 401);
      const leftover = await pool.query(
        `SELECT count(*)::int AS n FROM ops.password_reset_tokens
         WHERE user_id = (SELECT id FROM ops.users WHERE email = $1) AND used_at IS NULL`,
        [resetEmail]
      );
      assert.equal(leftover.rows[0].n, 0);
      const fresh = await jsonFetch(`${url}/api/ops/auth/login`, {
        method: "POST",
        body: { email: resetEmail, password: nextPassword }
      });
      assert.equal(fresh.status, 200);
    } finally {
      globalThis.fetch = previousFetch;
      if (prev == null) delete process.env.OPS_RETURN_RESET_URL;
      else process.env.OPS_RETURN_RESET_URL = prev;
    }
  });

  await t.test("a new forgot token invalidates previous unused tokens", async () => {
    const prev = process.env.OPS_RETURN_RESET_URL;
    process.env.OPS_RETURN_RESET_URL = "1";
    const email = `rotate-token.${suffix}@example.test`;
    await pool.query(
      `INSERT INTO ops.users (email, password_hash, role, is_active, display_name)
       VALUES ($1, $2, 'guide', true, 'Token rotate')`,
      [email, passwordHash]
    );
    try {
      const first = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email }
      });
      const second = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email }
      });
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      const oldToken = new URL(first.data.resetUrl).searchParams.get("token");
      const newToken = new URL(second.data.resetUrl).searchParams.get("token");
      assert.notEqual(oldToken, newToken);
      const stale = await jsonFetch(`${url}/api/ops/auth/reset`, {
        method: "POST",
        body: { token: oldToken, password: "fake-password-33" }
      });
      assert.equal(stale.status, 400);
      const ok = await jsonFetch(`${url}/api/ops/auth/reset`, {
        method: "POST",
        body: { token: newToken, password: "fake-password-33" }
      });
      assert.equal(ok.status, 200);
    } finally {
      if (prev == null) delete process.env.OPS_RETURN_RESET_URL;
      else process.env.OPS_RETURN_RESET_URL = prev;
    }
  });

  await t.test("forgot password requests are rate limited without enumerating accounts", async () => {
    const { forgotAccountLimit } = rateLimitConfig();
    const missing = `forgot-miss.${suffix}@example.test`;
    const existing = `forgot-hit.${suffix}@example.test`;
    await pool.query(
      `INSERT INTO ops.users (email, password_hash, role, is_active, display_name)
       VALUES ($1, $2, 'guide', true, 'Forgot limit')`,
      [existing, passwordHash]
    );
    await pool.query(`DELETE FROM ops.auth_attempts WHERE email_norm IN ($1, $2)`, [missing, existing]);
    for (let i = 0; i < forgotAccountLimit; i += 1) {
      const res = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email: missing }
      });
      assert.equal(res.status, 200);
    }
    const blockedMissing = await jsonFetch(`${url}/api/ops/auth/forgot`, {
      method: "POST",
      body: { email: missing }
    });
    assert.equal(blockedMissing.status, 429);
    assert.match(String(blockedMissing.data.error), /minutos/i);
    for (let i = 0; i < forgotAccountLimit; i += 1) {
      const res = await jsonFetch(`${url}/api/ops/auth/forgot`, {
        method: "POST",
        body: { email: existing }
      });
      assert.equal(res.status, 200);
    }
    const blockedExisting = await jsonFetch(`${url}/api/ops/auth/forgot`, {
      method: "POST",
      body: { email: existing }
    });
    assert.equal(blockedExisting.status, 429);
    await pool.query(`DELETE FROM ops.auth_attempts WHERE email_norm IN ($1, $2)`, [missing, existing]);
  });

  await t.test("cannot deactivate the last active admin", async () => {
    const snapshot = await pool.query(`SELECT id, is_active FROM ops.users WHERE role = 'admin'`);
    try {
      await pool.query(`UPDATE ops.users SET is_active = false WHERE role = 'admin' AND email <> $1`, [adminEmail]);
      const adminLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
        method: "POST",
        body: { email: adminEmail, password }
      });
      const row = await pool.query(`SELECT id FROM ops.users WHERE email = $1`, [adminEmail]);
      const res = await jsonFetch(`${url}/api/ops/users/${row.rows[0].id}`, {
        method: "PATCH",
        cookies: adminLogin.cookies,
        headers: { "X-CSRF-Token": adminLogin.cookies.sacramento_ops_csrf },
        body: { isActive: false }
      });
      assert.equal(res.status, 409);
    } finally {
      for (const row of snapshot.rows) {
        await pool.query(`UPDATE ops.users SET is_active = $2 WHERE id = $1`, [row.id, row.is_active]);
      }
    }
  });

  await t.test("changing role revokes existing sessions", async () => {
    const targetLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: guideEmail, password }
    });
    const adminLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    const guideRow = await pool.query(`SELECT id FROM ops.users WHERE email = $1`, [guideEmail]);
    const patched = await jsonFetch(`${url}/api/ops/users/${guideRow.rows[0].id}`, {
      method: "PATCH",
      cookies: adminLogin.cookies,
      headers: { "X-CSRF-Token": adminLogin.cookies.sacramento_ops_csrf },
      body: { role: "finance" }
    });
    assert.equal(patched.status, 200);
    const me = await jsonFetch(`${url}/api/ops/auth/me`, { cookies: targetLogin.cookies });
    assert.equal(me.status, 401);
    await pool.query(`UPDATE ops.users SET role = 'guide' WHERE email = $1`, [guideEmail]);
  });

  await t.test("admin can invite a guide after login and after CSRF rotation", async () => {
    const previousFetch = globalThis.fetch;
    let resendCalls = 0;
    globalThis.fetch = async (input, init) => {
      const href = typeof input === "string" ? input : String(input?.url || "");
      if (href.includes("api.resend.com")) {
        resendCalls += 1;
        throw new Error("no debe enviarse correo en pruebas");
      }
      return previousFetch(input, init);
    };
    try {
      const login = await jsonFetch(`${url}/api/ops/auth/login`, {
        method: "POST",
        body: { email: adminEmail, password }
      });
      assert.equal(login.status, 200);
      const profile = await pool.query(
        `INSERT INTO ops.guides (display_name, is_active) VALUES ('Adrián Verde', true) RETURNING id`
      );
      const guideId = profile.rows[0].id;
      const invited = await jsonFetch(`${url}/api/ops/users`, {
        method: "POST",
        cookies: login.cookies,
        headers: { "X-CSRF-Token": login.cookies[CSRF_COOKIE] },
        body: {
          email: `adrian.invite.${suffix}@example.test`,
          role: "guide",
          guideId
        }
      });
      assert.equal(invited.status, 201, JSON.stringify(invited.data));
      assert.equal(invited.data.user.role, "guide");
      assert.equal(invited.data.user.guideId, guideId);
      assert.equal(invited.data.inviteSent, false);
      assert.equal(
        (await pool.query(`SELECT user_id FROM ops.guides WHERE id = $1`, [guideId])).rows[0].user_id,
        invited.data.user.id
      );
      const snake = await jsonFetch(`${url}/api/ops/users`, {
        method: "POST",
        cookies: login.cookies,
        headers: { "X-CSRF-Token": login.cookies[CSRF_COOKIE] },
        body: {
          email: `snake.invite.${suffix}@example.test`,
          role: "guide",
          firstName: "Ignorado",
          guide_id: guideId
        }
      });
      assert.equal(snake.status, 409);
      const missingLink = await jsonFetch(`${url}/api/ops/users`, {
        method: "POST",
        cookies: login.cookies,
        headers: { "X-CSRF-Token": login.cookies[CSRF_COOKIE] },
        body: {
          email: `unlinked.invite.${suffix}@example.test`,
          role: "guide",
          firstName: "Sin",
          lastName: "Ficha"
        }
      });
      assert.equal(missingLink.status, 400);
      assert.match(String(missingLink.data.error), /perfil de guía/i);
      assert.equal(
        (await pool.query(`SELECT count(*)::int AS n FROM ops.users WHERE email = $1`, [
          `unlinked.invite.${suffix}@example.test`
        ])).rows[0].n,
        0
      );
      assert.equal(resendCalls, 0);

      await pool.query(
        `UPDATE ops.sessions SET last_seen_at = now() - interval '11 minutes'
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashToken(login.cookies[SID_COOKIE])]
      );
      const listed = await jsonFetch(`${url}/api/ops/users`, { cookies: login.cookies });
      assert.equal(listed.status, 200);
      const rotatedCsrf = listed.headers.get("X-CSRF-Token") || listed.cookies[CSRF_COOKIE];
      assert.ok(rotatedCsrf);
      assert.notEqual(rotatedCsrf, login.cookies[CSRF_COOKIE]);
      const nelaProfile = await pool.query(
        `INSERT INTO ops.guides (display_name, is_active) VALUES ('Nela Carbajal', true) RETURNING id`
      );
      const nelaGuideId = nelaProfile.rows[0].id;
      const stale = await jsonFetch(`${url}/api/ops/users`, {
        method: "POST",
        cookies: { ...login.cookies, ...listed.cookies },
        headers: { "X-CSRF-Token": login.cookies[CSRF_COOKIE] },
        body: {
          email: `nela.invite.${suffix}@example.test`,
          role: "guide",
          guideId: nelaGuideId
        }
      });
      assert.equal(stale.status, 403);
      assert.equal(stale.data.error, "CSRF inválido.");
      assert.equal(
        (await pool.query(`SELECT user_id FROM ops.guides WHERE id = $1`, [nelaGuideId])).rows[0].user_id,
        null
      );
      const sessionCookies = { ...login.cookies, ...listed.cookies, [CSRF_COOKIE]: rotatedCsrf };
      const afterRotate = await jsonFetch(`${url}/api/ops/users`, {
        method: "POST",
        cookies: sessionCookies,
        headers: { "X-CSRF-Token": rotatedCsrf },
        body: {
          email: `nela.invite.${suffix}@example.test`,
          role: "guide",
          guideId: nelaGuideId
        }
      });
      assert.equal(afterRotate.status, 201, JSON.stringify(afterRotate.data));
      assert.equal(afterRotate.data.user.role, "guide");
      assert.equal(afterRotate.data.user.guideId, nelaGuideId);
      assert.equal(afterRotate.data.inviteSent, false);
      assert.equal(
        (await pool.query(`SELECT user_id FROM ops.guides WHERE id = $1`, [nelaGuideId])).rows[0].user_id,
        afterRotate.data.user.id
      );
      assert.equal(resendCalls, 0);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  await t.test("legacy JWT cannot call ops user APIs", async () => {
    const res = await jsonFetch(`${url}/api/ops/users`, {
      headers: { Authorization: "Bearer legacy-ok" }
    });
    assert.equal(res.status, 401);
  });

  await t.test("guide session cannot access payments admin; staff session can", async () => {
    await pool.query(`UPDATE ops.users SET role = 'guide', is_active = true WHERE email = $1`, [guideEmail]);
    const guideLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: guideEmail, password }
    });
    const denied = await jsonFetch(`${url}/api/payments/admin/payments`, { cookies: guideLogin.cookies });
    assert.equal(denied.status, 403);
    const adminLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: adminEmail, password }
    });
    const allowed = await jsonFetch(`${url}/api/payments/admin/payments`, { cookies: adminLogin.cookies });
    assert.equal(allowed.status, 200);
    const jwt = await jsonFetch(`${url}/api/payments/admin/payments`, {
      headers: { Authorization: "Bearer legacy-ok" }
    });
    assert.equal(jwt.status, 200);
  });

  await t.test("a guide cannot read another guide resource", async () => {
    const other = await pool.query(
      `INSERT INTO ops.guides (display_name, is_active) VALUES ('Otro guía ficticio', true) RETURNING id`
    );
    const mine = await pool.query(
      `INSERT INTO ops.guides (display_name, user_id, is_active)
       VALUES ('Guía propio test', (SELECT id FROM ops.users WHERE email = $1), true)
       ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      [guideEmail]
    );
    const guideLogin = await jsonFetch(`${url}/api/ops/auth/login`, {
      method: "POST",
      body: { email: guideEmail, password }
    });
    const me = await jsonFetch(`${url}/api/ops/guide/me`, { cookies: guideLogin.cookies });
    assert.equal(me.status, 200);
    const own = await jsonFetch(`${url}/api/ops/guide/${mine.rows[0].id}`, { cookies: guideLogin.cookies });
    assert.equal(own.status, 200);
    const otherRes = await jsonFetch(`${url}/api/ops/guide/${other.rows[0].id}`, { cookies: guideLogin.cookies });
    assert.equal(otherRes.status, 403);
  });

  await t.test("security events do not store passwords", async () => {
    const rows = await pool.query(
      `SELECT metadata FROM ops.security_events WHERE event_type = 'login_failed' ORDER BY created_at DESC LIMIT 5`
    );
    const dumped = JSON.stringify(rows.rows);
    assert.equal(dumped.includes(password), false);
    assert.equal(dumped.toLowerCase().includes("fake-password"), false);
  });
});
