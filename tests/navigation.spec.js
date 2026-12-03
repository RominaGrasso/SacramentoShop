const { test, expect } = require("./fixtures");
const { revealCookieBanner } = require("./helpers/site");

test("El usuario puede explorar experiencias en inglés", async ({ page }) => {
  await page.goto("/");

  await page.locator('#sacramentoLanguagePrompt [data-lang="en"]').click();
  await page.waitForURL(/\/en\/(?:\?.*)?(?:#.*)?$/);
  await expect(page.locator("#sacramentoLanguagePrompt")).toHaveCount(0);

  const welcomeCta = page.locator("#sacramentoWelcomeModal [data-welcome-dismiss]");
  await expect(welcomeCta).toBeVisible();
  await expect(welcomeCta).toHaveText(/Explore experiences/i);
  await welcomeCta.click();
  await expect(page.locator("#sacramentoWelcomeModal")).toHaveCount(0);

  const heroCta = page.locator("#heroViewActivitiesBtn");
  await expect(heroCta).toBeVisible();
  await expect(heroCta).toHaveText(/View all activities/i);
  await heroCta.click();
  await expect(page.locator("#experiences")).toBeVisible();

  await revealCookieBanner(page);
  await page.locator("#cookie-consent .cookie-consent__btn--accept").click();
  await expect(page.locator("#cookie-consent")).not.toBeVisible();

  await expect(page.locator("body")).toBeVisible();
});
