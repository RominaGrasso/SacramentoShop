const { test, expect } = require("./fixtures");

test("La raíz muestra el selector de idioma", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle(/Sacramento Adventures/i);
  await expect(page.locator("body")).toBeVisible();
  await expect(page.locator("#sacramentoLanguagePrompt")).toBeVisible();
  const links = page.locator("a");
  expect(await links.count()).toBeGreaterThan(0);
});

test("La home en inglés carga el contenido comercial", async ({ page }) => {
  await page.goto("/en/");

  await expect(page).toHaveTitle(/Sacramento Adventures/i);
  await expect(page.locator("h1[data-translate='hero_title']")).toBeVisible();
  const links = page.locator("a");
  expect(await links.count()).toBeGreaterThan(0);
});
