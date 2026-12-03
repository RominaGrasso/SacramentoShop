const fs = require("fs");
const path = require("path");
const { test, expect } = require("./fixtures");
const { seedChosenLanguage, openHome, openExperience } = require("./helpers/site");

const HEAD_DIR = path.join(__dirname, "..", "test-results", "visual-head");
const BASE_DIR = path.join(__dirname, "..", "test-results", "visual-base-1d19e2a");
const REPORT = path.join(__dirname, "..", "test-results", "visual-vs-base-report.json");

const viewports = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

const shots = [
  { name: "home-en", lang: "en", kind: "home" },
  { name: "home-es", lang: "es", kind: "home" },
  { name: "experiencia-bodega-en", lang: "en", slug: "experiencia-bodega" },
  { name: "bodega-boutique-es", lang: "es", slug: "bodega-boutique" },
  { name: "quinton-pt", lang: "pt", slug: "quinton" },
  { name: "lasliebres-en", lang: "en", slug: "lasliebres" },
  { name: "romantic-en", lang: "en", slug: "romantic" },
  { name: "lasliebres-popup-en", lang: "en", slug: "lasliebres", popup: '[id="createMenuBtnrestaurante boutique"]' },
  { name: "romantic-popup-es", lang: "es", slug: "romantic", popup: "#createRomanticMenuBtn" }
];

function savePath(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

test.describe("Visual captures for comparison vs 1d19e2a", () => {
  for (const viewport of viewports) {
    test.describe(viewport.id, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      for (const shot of shots) {
        test(`${shot.name} ${viewport.id}`, async ({ page }) => {
          test.setTimeout(60_000);
          await seedChosenLanguage(page, shot.lang);
          if (shot.kind === "home") {
            await openHome(page, shot.lang);
          } else {
            await openExperience(page, shot.slug, shot.lang);
            await expect(page.locator("h1").first()).toBeVisible();
            if (shot.popup) {
              await page.locator(shot.popup).click();
              await page.locator(".popup-overlay.active").first().waitFor({ state: "visible" });
            }
          }
          const file = `${shot.name}-${viewport.id}.png`;
          await page.screenshot({ path: savePath(HEAD_DIR, file), fullPage: true });
          expect(fs.existsSync(path.join(HEAD_DIR, file))).toBe(true);
        });
      }
    });
  }

  test("write comparison report against 1d19e2a captures when present", async () => {
    const headFiles = fs.existsSync(HEAD_DIR) ? fs.readdirSync(HEAD_DIR).filter((f) => f.endsWith(".png")) : [];
    const baseFiles = fs.existsSync(BASE_DIR) ? fs.readdirSync(BASE_DIR).filter((f) => f.endsWith(".png")) : [];
    const report = {
      baseCommit: "1d19e2a",
      headDir: HEAD_DIR,
      baseDir: BASE_DIR,
      missingOnBase: headFiles.filter((f) => !baseFiles.includes(f)),
      missingOnHead: baseFiles.filter((f) => !headFiles.includes(f)),
      sizeDeltas: [],
      intentional: [
        "Localized copy (experiencia-bodega story, Las Liebres horseback+tasting names, Quintón/Quinton generic titles, romantic menu language).",
        "Withdrawn Home cards and builder skip slugs already authorized.",
        "Concatenated alt text cleanup."
      ],
      possibleRegressions: []
    };
    for (const file of headFiles.filter((f) => baseFiles.includes(f))) {
      const a = fs.statSync(path.join(BASE_DIR, file)).size;
      const b = fs.statSync(path.join(HEAD_DIR, file)).size;
      if (a !== b) {
        report.sizeDeltas.push({ file, baseBytes: a, headBytes: b, delta: b - a });
      }
    }
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    expect(headFiles.length).toBeGreaterThan(0);
  });
});
