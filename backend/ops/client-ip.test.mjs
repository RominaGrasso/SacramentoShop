import assert from "node:assert/strict";
import test from "node:test";
import { ipMatchesTrustEntry, normalizeIp, resolveClientIp } from "./client-ip.js";
import { parseCookieHeader } from "./parse-cookies.js";
import { cookieSecureFlag, serializeSidCookie, SID_COOKIE } from "./cookie-config.js";
import { isAllowedOrigin } from "./origin.js";
import { sanitizeMetadata } from "./security-events.js";
import { GENERIC_CREDENTIALS_ERROR } from "./auth-rate-limit.js";

test("normalizeIp strips ipv4-mapped prefix", () => {
  assert.equal(normalizeIp("::ffff:203.0.113.9"), "203.0.113.9");
});

test("trusted proxy CIDR match is required before honoring client IP header", () => {
  assert.equal(ipMatchesTrustEntry("203.0.113.10", "203.0.113.0/24"), true);
  assert.equal(ipMatchesTrustEntry("198.51.100.2", "203.0.113.0/24"), false);
  const prevHeader = process.env.OPS_CLIENT_IP_HEADER;
  const prevTrust = process.env.OPS_TRUSTED_PROXY_IPS;
  process.env.OPS_CLIENT_IP_HEADER = "x-nf-client-connection-ip";
  process.env.OPS_TRUSTED_PROXY_IPS = "203.0.113.0/24";
  try {
    const spoofed = resolveClientIp({
      ip: "198.51.100.2",
      socket: { remoteAddress: "198.51.100.2" },
      headers: { "x-nf-client-connection-ip": "8.8.8.8" }
    });
    assert.equal(spoofed.ip, "198.51.100.2");
    assert.equal(spoofed.source, "req.ip");

    const trusted = resolveClientIp({
      ip: "203.0.113.40",
      socket: { remoteAddress: "203.0.113.40" },
      headers: { "x-nf-client-connection-ip": "192.0.2.55" }
    });
    assert.equal(trusted.ip, "192.0.2.55");
    assert.equal(trusted.source, "trusted-header");
  } finally {
    if (prevHeader == null) delete process.env.OPS_CLIENT_IP_HEADER;
    else process.env.OPS_CLIENT_IP_HEADER = prevHeader;
    if (prevTrust == null) delete process.env.OPS_TRUSTED_PROXY_IPS;
    else process.env.OPS_TRUSTED_PROXY_IPS = prevTrust;
  }
});

test("session cookie is HttpOnly SameSite=Lax without Domain", () => {
  const header = serializeSidCookie("abc");
  assert.match(header, new RegExp(`^${SID_COOKIE}=`));
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Path=\//);
  assert.equal(/Domain=/i.test(header), false);
  if (cookieSecureFlag()) assert.match(header, /Secure/);
});

test("strict Origin allows site and local http hosts only", () => {
  assert.equal(isAllowedOrigin("https://sacraadventures.com"), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:4173"), true);
  assert.equal(isAllowedOrigin("http://localhost:4173"), true);
  assert.equal(isAllowedOrigin("https://evil.example"), false);
  assert.equal(isAllowedOrigin(""), false);
});

test("security metadata strips secrets", () => {
  const clean = sanitizeMetadata({
    role: "admin",
    password: "nope",
    token: "abc",
    cookie: "sid",
    ipSource: "req.ip"
  });
  assert.equal(clean.role, "admin");
  assert.equal(clean.ipSource, "req.ip");
  assert.equal("password" in clean, false);
  assert.equal("token" in clean, false);
  assert.equal("cookie" in clean, false);
});

test("login error copy is generic", () => {
  assert.equal(GENERIC_CREDENTIALS_ERROR, "Credenciales inválidas.");
});

test("parseCookieHeader decodes values", () => {
  const cookies = parseCookieHeader("sacramento_ops_sid=a%2Bb; other=1");
  assert.equal(cookies.sacramento_ops_sid, "a+b");
  assert.equal(cookies.other, "1");
});
