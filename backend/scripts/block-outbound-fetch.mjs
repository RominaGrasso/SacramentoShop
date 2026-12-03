/**
 * Test-only: fail closed on any fetch so webhook tests cannot reach Plexo, Handy, or Resend.
 * Loaded with `node --import` when spawning the backend; not used by Render `npm start`.
 */
import fs from "node:fs";

const blocked = [];
const logFile = String(process.env.PAYMENT_TEST_BLOCKED_FETCH_LOG || "").trim();

function urlOf(input) {
  if (typeof input === "string") return input;
  if (input && typeof input === "object" && typeof input.url === "string") return input.url;
  return String(input);
}

globalThis.fetch = async (input) => {
  const url = urlOf(input);
  blocked.push(url);
  if (logFile) {
    try {
      fs.appendFileSync(logFile, `${url}\n`);
    } catch {
      /* ignore */
    }
  }
  throw new Error(`BLOCKED_FETCH ${url}`);
};

globalThis.__SACRAMENTO_BLOCKED_FETCH__ = blocked;
