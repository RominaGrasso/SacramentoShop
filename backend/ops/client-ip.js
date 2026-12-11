function normalizeIp(raw) {
  let ip = String(raw || "").trim();
  if (!ip) return "";
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return ip;
}

function isIpv4(ip) {
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip);
}

function ipv4ToInt(ip) {
  return ip.split(".").reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

function ipv4InCidr(ip, cidr) {
  const [base, bitsRaw] = cidr.split("/");
  const bits = bitsRaw == null ? 32 : Number(bitsRaw);
  if (!isIpv4(base) || !isIpv4(ip) || !Number.isFinite(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

function ipMatchesTrustEntry(ip, entry) {
  const spec = String(entry || "").trim();
  if (!spec || !ip) return false;
  if (spec.includes("/")) {
    if (isIpv4(ip) && isIpv4(spec.split("/")[0])) return ipv4InCidr(ip, spec);
    return false;
  }
  return normalizeIp(spec) === ip;
}

export function trustedProxyList() {
  return String(process.env.OPS_TRUSTED_PROXY_IPS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function clientIpHeaderName() {
  return String(process.env.OPS_CLIENT_IP_HEADER || "").trim().toLowerCase();
}

/**
 * Client IP for rate limits.
 * Default: Express `req.ip` after `trust proxy` hops (Render).
 * Optional header (e.g. Netlify `x-nf-client-connection-ip`) is used only when
 * `req.ip` matches OPS_TRUSTED_PROXY_IPS. Client-supplied X-Forwarded-For is
 * never trusted on its own.
 */
export function resolveClientIp(req) {
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  const expressIp = normalizeIp(req.ip) || socketIp;
  const header = clientIpHeaderName();
  const trusted = trustedProxyList();
  if (header && trusted.length) {
    const raw = req.headers?.[header];
    const candidate = normalizeIp(String(Array.isArray(raw) ? raw[0] : raw || "").split(",")[0]);
    if (candidate && trusted.some((entry) => ipMatchesTrustEntry(expressIp, entry))) {
      return { ip: candidate, source: "trusted-header" };
    }
  }
  return { ip: expressIp || "0.0.0.0", source: "req.ip" };
}

export function requestUserAgent(req) {
  return String(req.headers?.["user-agent"] || "").slice(0, 400);
}

export { normalizeIp, ipMatchesTrustEntry };
