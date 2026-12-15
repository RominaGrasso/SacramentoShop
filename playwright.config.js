const { defineConfig, devices } = require("@playwright/test");

const PORT = process.env.PLAYWRIGHT_PORT || "4173";
const portNum = Number(PORT);
const defaultBaseURL = `http://127.0.0.1:${PORT}`;
const baseURL = process.env.PLAYWRIGHT_BASE_URL || defaultBaseURL;
const startLocalServer = !process.env.PLAYWRIGHT_BASE_URL;
const threadedStaticServer = `python3 -c "from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler; ThreadingHTTPServer(('127.0.0.1', ${portNum}), SimpleHTTPRequestHandler).serve_forever()"`;

module.exports = defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.PLAYWRIGHT_BASE_URL || process.env.CI ? 1 : undefined,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off"
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    },
    {
      name: "firefox",
      testMatch: /ops-auth\.spec\.js/,
      use: { ...devices["Desktop Firefox"] }
    },
    {
      name: "webkit",
      testMatch: /ops-auth\.spec\.js|ops-guide-portal-responsive\.spec\.js/,
      use: { ...devices["Desktop Safari"] }
    }
  ],
  webServer: startLocalServer
    ? {
        command: `npm run prerender && ${threadedStaticServer}`,
        url: `${defaultBaseURL}/en/`,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000
      }
    : undefined
});
