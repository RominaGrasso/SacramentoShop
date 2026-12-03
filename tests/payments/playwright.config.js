import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testsDir, "../..");
const tmp = path.join(testsDir, ".tmp");
const storeDir = path.join(tmp, "store");
const blockedLog = path.join(tmp, "backend-blocked-fetch.log");

fs.mkdirSync(storeDir, { recursive: true });
fs.writeFileSync(path.join(storeDir, "payment-links.json"), "[]");
fs.writeFileSync(blockedLog, "");

const API_PORT = 18787;
const STATIC_PORT = 14173;

export default defineConfig({
  testDir: testsDir,
  testMatch: "**/*.spec.js",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: true,
  retries: 0,
  reporter: [["list"]],
  outputDir: path.join(tmp, "test-results"),
  use: {
    baseURL: `http://127.0.0.1:${STATIC_PORT}`,
    trace: "off",
    screenshot: "off",
    video: "off"
  },
  projects: [
    {
      name: "desktop",
      use: { browserName: "chromium", viewport: { width: 1280, height: 800 } }
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 5"], browserName: "chromium" }
    }
  ],
  webServer: [
    {
      command: `node helpers/static-server.mjs`,
      cwd: testsDir,
      port: STATIC_PORT,
      reuseExistingServer: false,
      env: {
        ...process.env,
        SACRAMENTO_E2E_STATIC_PORT: String(STATIC_PORT)
      }
    },
    {
      command: "node --import ./scripts/block-outbound-fetch.mjs server.js",
      cwd: path.join(root, "backend"),
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: false,
      env: {
        ...process.env,
        PORT: String(API_PORT),
        PAYMENT_MODE: "mock",
        PAYMENT_STORE_DIR: storeDir,
        PAYMENT_TEST_BLOCKED_FETCH_LOG: blockedLog,
        PLEXO_PFX_PATH: "",
        PLEXO_PFX_BASE64: "",
        PLEXO_CERT_PASSWORD: "",
        PLEXO_GATEWAY_URL: "",
        HANDY_TOKEN: "",
        HANDY_CREATE_URL: "",
        RESEND_API_KEY: "",
        NOTIFICATION_EMAIL: "",
        CORS_LOG_REJECTED: "0",
        PAYMENT_DEBUG_LOG: "true"
      }
    }
  ]
});
