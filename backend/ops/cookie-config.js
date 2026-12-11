export const SID_COOKIE = "sacramento_ops_sid";
export const CSRF_COOKIE = "sacramento_ops_csrf";

export const IDLE_MS = 60 * 60 * 1000;
export const MAX_SESSION_MS = 24 * 60 * 60 * 1000;
export const ROTATE_AFTER_MS = 10 * 60 * 1000;

export function cookieSecureFlag() {
  const raw = String(process.env.OPS_COOKIE_SECURE || "").trim();
  if (/^(1|true|yes)$/i.test(raw)) return true;
  if (/^(0|false|no)$/i.test(raw)) return false;
  return process.env.NODE_ENV === "production";
}

function cookieBase({ httpOnly, maxAgeMs }) {
  const parts = [
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}`
  ];
  if (httpOnly) parts.push("HttpOnly");
  if (cookieSecureFlag()) parts.push("Secure");
  return parts;
}

export function serializeSidCookie(token, maxAgeMs = MAX_SESSION_MS) {
  return [`${SID_COOKIE}=${encodeURIComponent(token)}`, ...cookieBase({ httpOnly: true, maxAgeMs })].join("; ");
}

export function serializeCsrfCookie(token, maxAgeMs = MAX_SESSION_MS) {
  return [`${CSRF_COOKIE}=${encodeURIComponent(token)}`, ...cookieBase({ httpOnly: false, maxAgeMs })].join("; ");
}

export function expireSidCookie() {
  return [`${SID_COOKIE}=`, ...cookieBase({ httpOnly: true, maxAgeMs: 0 })].join("; ");
}

export function expireCsrfCookie() {
  return [`${CSRF_COOKIE}=`, ...cookieBase({ httpOnly: false, maxAgeMs: 0 })].join("; ");
}

export function cookieConfigForDocs() {
  return {
    name: SID_COOKIE,
    csrfName: CSRF_COOKIE,
    httpOnly: true,
    csrfHttpOnly: false,
    secure: cookieSecureFlag(),
    sameSite: "Lax",
    domain: null,
    path: "/",
    idleMinutes: 60,
    maxHours: 24
  };
}
