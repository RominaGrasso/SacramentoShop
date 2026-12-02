const { test, expect } = require("./fixtures");
const { seedChosenLanguage, openHome, openCabal } = require("./helpers/site");

const LOCALES = ["en", "es", "pt"];
const VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

function isInternal(url, origin) {
  try {
    const parsed = new URL(url);
    return parsed.origin === origin;
  } catch {
    return false;
  }
}

function shouldIgnorePath(pathname) {
  return (
    pathname === "/favicon.ico" ||
    pathname.endsWith("/favicon.ico") ||
    pathname.includes("googletagmanager") ||
    pathname.includes("facebook.com")
  );
}

async function collectPageIssues(page) {
  const origin = new URL(page.url()).origin;
  const notFound = [];
  const jsErrors = [];

  page.on("response", (response) => {
    const url = response.url();
    if (!isInternal(url, origin)) return;
    const pathname = new URL(url).pathname;
    if (shouldIgnorePath(pathname)) return;
    const type = response.request().resourceType();
    if (type === "document") return;
    if (response.status() === 404) {
      notFound.push(`${type} ${response.status()} ${pathname}`);
    }
  });

  page.on("pageerror", (error) => {
    jsErrors.push(error.message);
  });

  return {
    notFound,
    jsErrors,
    async waitForImages() {
      await page.evaluate(async () => {
        const imgs = [...document.images];
        await Promise.all(
          imgs.map((img) => {
            img.loading = "eager";
            if (img.complete) return Promise.resolve();
            return new Promise((resolve) => {
              img.addEventListener("load", resolve, { once: true });
              img.addEventListener("error", resolve, { once: true });
            });
          })
        );
      });
    }
  };
}

async function assertVisibleImages(page, selector) {
  const images = page.locator(selector);
  const count = await images.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const img = images.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect(img).toBeVisible();
    expect(
      await img.evaluate((node) => node.complete && node.naturalWidth > 0)
    ).toBe(true);
  }
}

test.describe("Native URL and src APIs on localized pages", () => {
  test("does not wrap window.URL or HTML src setters", async ({ page }) => {
    await seedChosenLanguage(page, "en");
    await openCabal(page, "en");
    const api = await page.evaluate(() => {
      const relative = new URL("../Assets/images/sacramento-logo-new.svg", window.location.href);
      const absolute = new URL("/Assets/images/sacramento-logo-new.svg", window.location.origin);
      const blob = URL.createObjectURL(new Blob(["x"], { type: "text/plain" }));
      URL.revokeObjectURL(blob);
      return {
        urlName: window.URL.name,
        srcPatched: !!(window.HTMLScriptElement && window.HTMLScriptElement.prototype.__sacramentoSrcPatched),
        relativePath: relative.pathname,
        absolutePath: absolute.pathname,
        blobProtocol: new URL(blob).protocol,
        dataHref: new URL("data:text/plain,ok").protocol,
        httpsHref: new URL("https://checkout.example/pay").href
      };
    });
    expect(api.urlName).toBe("URL");
    expect(api.srcPatched).toBe(false);
    expect(api.absolutePath).toBe("/Assets/images/sacramento-logo-new.svg");
    expect(api.relativePath).toContain("/en/");
    expect(api.blobProtocol).toBe("blob:");
    expect(api.dataHref).toBe("data:");
    expect(api.httpsHref).toBe("https://checkout.example/pay");
  });
});

test.describe("Prerendered asset loading", () => {
  for (const viewport of VIEWPORTS) {
    test.describe(viewport.id, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      for (const lang of LOCALES) {
        test(`home ${lang} ${viewport.id} has no internal 404s`, async ({ page }) => {
          await seedChosenLanguage(page, lang);
          const issues = await collectPageIssues(page);
          await openHome(page, lang);
          await issues.waitForImages();
          await assertVisibleImages(page, "header .logo img");
          const cabalCover = page.locator("#home-cabal-card .carousel-track img").first();
          await cabalCover.scrollIntoViewIfNeeded();
          await expect(cabalCover).toBeVisible();
          expect(
            await cabalCover.evaluate((img) => img.complete && img.naturalWidth > 0)
          ).toBe(true);
          expect(issues.notFound, issues.notFound.join("\n")).toEqual([]);
          expect(issues.jsErrors, issues.jsErrors.join("\n")).toEqual([]);
        });

        test(`cabalgata ${lang} ${viewport.id} gallery, lightbox and assets`, async ({
          page
        }) => {
          await seedChosenLanguage(page, lang);
          const issues = await collectPageIssues(page);
          await openCabal(page, lang);
          await issues.waitForImages();
          await assertVisibleImages(page, "header .logo img");
          await assertVisibleImages(page, ".gallery-grid img");

          const first = page.locator(".gallery-grid img").first();
          await first.click();
          const lightbox = page.locator("#lightbox");
          await expect(lightbox).toHaveClass(/active/);
          const lightboxImg = page.locator("#lightboxImg");
          await expect(lightboxImg).toBeVisible();
          expect(
            await lightboxImg.evaluate((img) => img.complete && img.naturalWidth > 0)
          ).toBe(true);
          await page.locator("#closeLightbox").click();
          await expect(lightbox).not.toHaveClass(/active/);

          expect(issues.notFound, issues.notFound.join("\n")).toEqual([]);
          expect(issues.jsErrors, issues.jsErrors.join("\n")).toEqual([]);
        });
      }
    });
  }
});
