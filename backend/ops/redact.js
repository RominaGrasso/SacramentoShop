/** Strip secrets from connection strings before any log or HTTP body. */

export function redactConnectionString(value) {
  const raw = String(value || "");
  if (!raw) return "";
  try {
    const withProto = raw.includes("://") ? raw : `postgres://${raw}`;
    const u = new URL(withProto);
    if (u.password) u.password = "***";
    if (u.username) u.username = u.username ? "***" : "";
    const out = u.toString();
    return raw.includes("://") ? out : out.replace(/^postgres:\/\//, "");
  } catch {
    return raw.replace(/:([^:@/]+)@/, ":***@");
  }
}

export function assertNoSecretInText(text) {
  const s = String(text || "");
  if (/postgres(ql)?:\/\/[^/\s]+:[^@/\s]+@/i.test(s)) {
    throw new Error("Refusing to emit a connection string with credentials");
  }
}
