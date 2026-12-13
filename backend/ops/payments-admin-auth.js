import { loadSession, canAccessPaymentsAdmin, publicUser } from "./session.js";

export async function requirePaymentsAdmin(req, res, next, { verifyAdminToken, legacyJwtEnabled }) {
  try {
    const loaded = await loadSession(req);
    if (loaded) {
      const user = publicUser(loaded.row);
      if (user.role === "guide") {
        return res.status(403).json({ error: "Forbidden." });
      }
      if (!canAccessPaymentsAdmin(user)) {
        return res.status(403).json({ error: "Forbidden." });
      }
      req.admin = { sub: "sacramento-admin", email: user.email, role: user.role, userId: user.id, auth: "session" };
      req.opsUser = user;
      return next();
    }

    if (!legacyJwtEnabled) {
      return res.status(401).json({ error: "Invalid or expired admin token." });
    }

    const auth = req.headers.authorization || "";
    const m = /^Bearer\s+(\S+)/i.exec(auth);
    if (!m) {
      return res.status(401).json({ error: "Missing or invalid Authorization header." });
    }
    const payload = verifyAdminToken(m[1]);
    if (!payload) {
      return res.status(401).json({ error: "Invalid or expired admin token." });
    }
    req.admin = { ...payload, auth: "legacy-jwt" };
    return next();
  } catch (err) {
    return next(err);
  }
}
