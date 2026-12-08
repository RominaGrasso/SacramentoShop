const { test, expect } = require("./fixtures");
const { seedLanguagePreference, dismissWelcomeIfPresent } = require("./helpers/site");

const LODGING_SLUGS = [
  "hotel-royal.html",
  "hotel-radisson.html",
  "hotel-sheraton.html",
  "mision-night.html"
];

const COUNT_COPY = {
  en: "4 experiences",
  es: "4 experiencias",
  pt: "4 experiências"
};

const VIEWPORTS = [
  { id: "desktop", width: 1280, height: 800 },
  { id: "tablet", width: 768, height: 1024 },
  { id: "mobile", width: 390, height: 844 }
];

async function openLodgingModal(page) {
  await dismissWelcomeIfPresent(page);
  const reject = page.locator("#cookie-consent .cookie-consent__btn--reject");
  if (await reject.isVisible().catch(() => false)) {
    await reject.click();
  }
  await page.locator('.home-category-chip[data-home-nav="lodging"]').click();
  await expect(page.locator("#homeCategoryModal")).toHaveClass(/is-open/);
}

async function lodgingModalHrefs(page) {
  const hrefs = await page.locator("#homeCategoryModalCards .card .card-buttons a.btn").evaluateAll((links) =>
    links.map((a) => {
      const href = String(a.getAttribute("href") || "");
      const match = href.match(/([^/?#]+\.html)(?:[?#]|$)/i);
      return match ? match[1].toLowerCase() : href;
    })
  );
  return hrefs;
}

for (const viewport of VIEWPORTS) {
  for (const lang of ["en", "es", "pt"]) {
    test.describe(`lodging category modal ${viewport.id} ${lang}`, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test(`lists all four active lodgings and a matching count`, async ({ page }) => {
        await seedLanguagePreference(page, { lang, chosen: true, cookies: "rejected" });
        await page.goto("/Home/index.html");
        await openLodgingModal(page);

        const cards = page.locator("#homeCategoryModalCards .card.card--category-modal");
        await expect(cards).toHaveCount(4);
        await expect(page.locator("#homeCategoryModalCount")).toHaveText(COUNT_COPY[lang]);

        const hrefs = await lodgingModalHrefs(page);
        expect(hrefs).toEqual(LODGING_SLUGS);

        const lastCard = cards.nth(3);
        await lastCard.scrollIntoViewIfNeeded();
        const lastBtn = lastCard.locator(".card-buttons a.btn");
        await expect(lastBtn).toBeVisible();

        const btnBox = await lastBtn.boundingBox();
        const ctaBox = await page.locator("#homeCategoryModalScrollBtn").boundingBox();
        expect(btnBox).toBeTruthy();
        expect(ctaBox).toBeTruthy();
        expect(btnBox.y + btnBox.height).toBeLessThanOrEqual(ctaBox.y + 4);

        const imageHeights = await cards.evaluateAll((nodes) =>
          nodes.map((card) => {
            const img = card.querySelector(".carousel-track img");
            if (!img) return 0;
            return Math.round(img.getBoundingClientRect().height);
          })
        );
        expect(imageHeights.every((h) => h === imageHeights[0] && h >= 200)).toBe(true);
      });
    });
  }
}
