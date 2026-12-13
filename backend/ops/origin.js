const DEFAULT_ALLOWED_ORIGINS = [
  "https://sacraadventures.com",
  "https://www.sacraadventures.com",
  "https://rominagrasso.github.io"
];

export function parseAllowedOrigins(env = process.env) {
  const fromList = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if (fromList.length > 0) return fromList;
  const legacy = String(env.ALLOWED_ORIGIN || "").trim();
  if (legacy && legacy !== "*") return [legacy];
  return DEFAULT_ALLOWED_ORIGINS;
}

export function isLocalDevOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export function isAllowedOrigin(origin, env = process.env) {
  if (!origin) return false;
  if (parseAllowedOrigins(env).includes(origin)) return true;
  return isLocalDevOrigin(origin);
}

export function originFromRequest(req) {
  const origin = String(req.headers?.origin || "").trim();
  if (origin) return origin;
  const referer = String(req.headers?.referer || "").trim();
  if (!referer) return "";
  try {
    return new URL(referer).origin;
  } catch {
    return "";
  }
}

export function requireAllowedOrigin(req, res, next) {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  const origin = String(req.headers?.origin || "").trim();
  if (!origin || !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: "Origin no permitido." });
  }
  return next();
}
