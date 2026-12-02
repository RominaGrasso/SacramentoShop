const { test: base, expect } = require("@playwright/test");
const { attachAutomationRoutes, patchNavigationToDomContentLoaded } = require("./helpers/site");

const test = base.extend({
  context: async ({ context }, use) => {
    await attachAutomationRoutes(context);
    context.on("page", patchNavigationToDomContentLoaded);
    await use(context);
  },
  page: async ({ page }, use) => {
    patchNavigationToDomContentLoaded(page);
    await use(page);
  }
});

module.exports = { test, expect };
