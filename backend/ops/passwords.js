import argon2 from "argon2";

const ARGON2_OPTS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1
};

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function passwordMeetsPolicy(password) {
  const p = String(password || "");
  return p.length >= 12 && p.length <= 200;
}

export async function hashPassword(password) {
  return argon2.hash(String(password), ARGON2_OPTS);
}

export async function verifyPassword(hash, password) {
  if (!hash || !password) return false;
  try {
    return await argon2.verify(String(hash), String(password));
  } catch {
    return false;
  }
}
