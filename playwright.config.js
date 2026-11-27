const { defineConfig, devices } = require("@playwright/test");

const PORT = process.env.PLAYWRIGHT_PORT || "4173";
const defaultBaseURL = `http://127.0.0.1:${PORT}`;
const baseURL = process.env.PLAYWRIGHT_BASE_URL || defaultBaseURL;
const startLocalServer = !process.env.PLAYWRIGHT_BASE_URL;

module.exports = defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    locale: "en-US",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "off"
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    }
  ],
  webServer: startLocalServer
    ? {
        command: `python3 -m http.server ${PORT} --bind 127.0.0.1`,
        url: `${defaultBaseURL}/Home/index.html`,
        reuseExistingServer: !process.env.CI,
        timeout: 30_000
      }
    : undefined
});
