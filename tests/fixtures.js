const { test: base, expect } = require("@playwright/test");
const { blockTracking } = require("./helpers/site");

const test = base.extend({
  page: async ({ page }, use) => {
    await blockTracking(page);
    await use(page);
  }
});

module.exports = { test, expect };
