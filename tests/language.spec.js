const { test, expect } = require("./fixtures");
const {
  COPY,
  seedChosenLanguage,
  openHome,
  choosePromptLanguage,
  dismissWelcomeIfPresent
} = require("./helpers/site");

test.describe("Language baseline", () => {
  test("shows the first-visit language prompt", async ({ page }) => {
    await page.goto("/");
    const prompt = page.locator("#sacramentoLanguagePrompt");
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole("heading", { name: /choose your language/i })).toBeVisible();
    await expect(prompt.locator('[data-lang="en"]')).toBeVisible();
    await expect(prompt.locator('[data-lang="es"]')).toBeVisible();
    await expect(prompt.locator('[data-lang="pt"]')).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/sacramento-awaiting-lang/);
  });

  for (const lang of ["en", "es", "pt"]) {
    test(`selecting ${lang} from the prompt applies that language`, async ({ page }) => {
      await page.goto("/");
      await choosePromptLanguage(page, lang);
      await dismissWelcomeIfPresent(page);

      await expect(page).toHaveURL(new RegExp(`/${lang}/(?:\\?.*)?(?:#.*)?$`));
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY[lang].hero);
      await expect(page.locator(`header .lang-btn[data-lang="${lang}"]`)).toHaveClass(/active/);
      expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe(lang);
      expect(await page.evaluate(() => localStorage.getItem("sacramentoLanguageChosen"))).toBe(
        "1"
      );
    });
  }

  test("header language switcher changes EN, ES and PT", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page);

    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);

    await page.locator('header .lang-btn[data-lang="pt"]').click();
    await page.waitForURL(/\/pt\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "pt");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.pt.hero);

    await page.locator('header .lang-btn[data-lang="en"]').click();
    await page.waitForURL(/\/en\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.en.hero);
  });

  test("chosen language persists after reload", async ({ page }) => {
    await page.goto("/");
    await choosePromptLanguage(page, "es");
    await dismissWelcomeIfPresent(page);
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);

    await page.reload();
    await expect(page.locator("#sacramentoLanguagePrompt")).toHaveCount(0);
    await expect(page).toHaveURL(/\/es\/(?:\?.*)?(?:#.*)?$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.locator("h1[data-translate='hero_title']")).toHaveText(COPY.es.hero);
    expect(await page.evaluate(() => localStorage.getItem("selectedLanguage"))).toBe("es");
  });
});
