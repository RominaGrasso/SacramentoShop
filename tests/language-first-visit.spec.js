const { test, expect } = require("./fixtures");
const { COPY, choosePromptLanguage, dismissWelcomeIfPresent } = require("./helpers/site");

const PROMPT = "#sacramentoLanguagePrompt";

test.describe("First-visit language prompt on every entry page", () => {
  test.use({ locale: "es-UY" });

  test("gateway / still shows the prompt in a clean context", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(PROMPT)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBeNull();
  });

  test("Home/index.html shows the prompt instead of inferring locale from the browser", async ({
    page
  }) => {
    await page.goto("/Home/index.html");
    await expect(page).toHaveURL(/\/Home\/index\.html$/);
    await expect(page.locator(PROMPT)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBeNull();
  });

  test("Radisson lodging page shows the prompt on first visit", async ({ page }) => {
    await page.goto("/Actividades/hotel-radisson.html");
    await expect(page.locator(PROMPT)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBeNull();
  });

  test("Sheraton lodging page shows the same first-visit prompt", async ({ page }) => {
    await page.goto("/Actividades/hotel-sheraton.html");
    await expect(page.locator(PROMPT)).toBeVisible();
  });

  test("choosing a language on Home persists and is not asked again on Radisson", async ({
    page
  }) => {
    await page.goto("/Home/index.html");
    await choosePromptLanguage(page, "es");
    await dismissWelcomeIfPresent(page);
    await expect(page).toHaveURL(/\/es\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator(PROMPT)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("es");
    expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBe("1");

    await page.goto("/Actividades/hotel-radisson.html");
    await expect(page.locator(PROMPT)).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.locator("h2[data-translate='radisson_about_title']")).toContainText(
      "Radisson Hotel Colonia del Sacramento"
    );
  });

  test("choosing a language on Radisson persists on Home and skips the prompt", async ({
    page
  }) => {
    await page.goto("/Actividades/hotel-radisson.html");
    await expect(page.locator(PROMPT)).toBeVisible();
    await page.locator(`${PROMPT} [data-lang="pt"]`).click();
    await expect(page.locator(PROMPT)).toHaveCount(0);
    await expect(page).toHaveURL(/\/Actividades\/hotel-radisson\.html/);
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("pt");
    expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBe("1");
    await expect(page.locator("html")).toHaveAttribute("lang", "pt");

    await page.goto("/Home/index.html");
    await expect(page.locator(PROMPT)).toHaveCount(0);
    await expect(page).toHaveURL(/\/pt\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.pt.hero);
  });
});
