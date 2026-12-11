import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const BACKEND_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Always resolve backend/.env from this file's directory, not process.cwd(). */
export function backendEnvPath() {
  return path.join(BACKEND_DIR, ".env");
}

export function loadBackendEnv() {
  const envPath = backendEnvPath();
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    return envPath;
  }
  dotenv.config();
  return null;
}
