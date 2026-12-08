const { test, expect } = require("./fixtures");
const { seedChosenLanguage, openHome, openCabal } = require("./helpers/site");
const { expectSitemapMatchesCatalog } = require("./helpers/sitemap-catalog");

const ORIGIN = "https://sacraadventures.com";

function urlBlocks(xml) {
  return xml.match(/<url>[\s\S]*?<\/url>/g) || [];
}

function locOf(block) {
  return [...block.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

test.describe("SEO technical", () => {
  test("sitemap.xml is valid, unique, and omits private URLs", async ({ request }) => {
    const res = await request.get("/sitemap.xml");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"] || "").toMatch(/xml|text/);
    const xml = await res.text();
    expect(xml).toContain("<urlset");

    const blocks = urlBlocks(xml);
    expect(blocks.length).toBeGreaterThan(10);
    const locs = [];
    for (const block of blocks) {
      const found = locOf(block);
      expect(found, block).toHaveLength(1);
      locs.push(found[0]);
    }
    expect(new Set(locs).size).toBe(locs.length);

    expect(locs).toContain(`${ORIGIN}/`);
    expect(locs).toContain(`${ORIGIN}/en/`);
    expect(locs).toContain(`${ORIGIN}/es/`);
    expect(locs).toContain(`${ORIGIN}/pt/`);
    expect(locs).toContain(`${ORIGIN}/en/actividades/cabal/`);
    expect(locs).toContain(`${ORIGIN}/es/actividades/cabal/`);
    expect(locs).toContain(`${ORIGIN}/pt/actividades/cabal/`);
    expect(locs).not.toContain(`${ORIGIN}/Actividades/cabal.html`);
    for (const slug of ["kayak", "mate", "bike", "walkingtour"]) {
      expect(locs).toContain(`${ORIGIN}/en/actividades/${slug}/`);
      expect(locs).toContain(`${ORIGIN}/es/actividades/${slug}/`);
      expect(locs).toContain(`${ORIGIN}/pt/actividades/${slug}/`);
      expect(locs).not.toContain(`${ORIGIN}/Actividades/${slug}.html`);
    }
    await expectSitemapMatchesCatalog(expect, xml);
    expect(locs).toContain(`${ORIGIN}/en/actividades/bodega-boutique/`);
    expect(locs).toContain(`${ORIGIN}/es/actividades/sunset-boat/`);
    expect(locs).toContain(`${ORIGIN}/pt/actividades/romantic/`);
    expect(locs).toContain(`${ORIGIN}/paquetes/index.html`);
    expect(locs).not.toContain(`${ORIGIN}/Home/admin.html`);
    expect(locs.some((u) => /payment/i.test(u))).toBe(false);
    expect(locs.some((u) => /aero|lupajack|beerbike|disfraz/i.test(u))).toBe(false);
  });

  test("sitemap file paths return HTTP 200 on the local static server", async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const paths = locs.map((u) => new URL(u).pathname);
    const sample = [
      "/",
      "/en/",
      "/en/actividades/cabal/",
      "/en/actividades/kayak/",
      "/es/actividades/mate/",
      "/pt/actividades/bike/",
      "/en/actividades/walkingtour/",
      "/en/actividades/bodega-boutique/",
      "/pt/actividades/quinton/",
      "/Home/agencies.html",
      "/paquetes/index.html",
      "/Actividades/hotel-radisson.html"
    ];
    for (const path of sample) {
      expect(paths).toContain(path);
      const res = await request.get(path);
      expect(res.status(), path).toBe(200);
    }
  });

  test("Radisson lodging page is indexable with a self canonical and no localized hreflang", async ({
    request
  }) => {
    const path = "/Actividades/hotel-radisson.html";
    const xml = await (await request.get("/sitemap.xml")).text();
    expect(xml).toContain(`${ORIGIN}${path}`);
    expect(xml).not.toContain(`${ORIGIN}/en/actividades/hotel-radisson/`);
    expect(xml).not.toContain(`${ORIGIN}/es/actividades/hotel-radisson/`);
    expect(xml).not.toContain(`${ORIGIN}/pt/actividades/hotel-radisson/`);

    const res = await request.get(path);
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toContain(`href="${ORIGIN}${path}" rel="canonical"`);
    expect(html).not.toMatch(
      /<meta[^>]*(?:name="robots"[^>]*content="[^"]*noindex|content="[^"]*noindex[^"]*"[^>]*name="robots")/i
    );
    expect(html).not.toMatch(/hreflang=/i);
    expect(html).not.toContain("/en/actividades/hotel-radisson/");
    expect(html).not.toContain('rel="canonical" href="https://sacraadventures.com/en/');
  });

  test("robots.txt disallows admin, lists the sitemap, and does not hide payment pages", async ({
    request
  }) => {
    const res = await request.get("/robots.txt");
    expect(res.status()).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/User-agent:\s*\*/i);
    expect(text).toMatch(/Disallow:\s*\/Home\/admin\.html/);
    expect(text).toMatch(/Sitemap:\s*https:\/\/sacraadventures\.com\/sitemap\.xml/);
    expect(text).not.toMatch(/payment/i);
  });

  test("home HTML has title, meta description and self canonical", async ({ request }) => {
    const html = await (await request.get("/en/")).text();
    expect(html).toMatch(/<title[^>]*>[^<]*Sacramento Adventures/i);
    expect(html).toMatch(
      /<meta[^>]*name="description"[^>]*content="[^"]{40,}"|<meta[^>]*content="[^"]{40,}"[^>]*name="description"/
    );
    expect(html).toContain('href="https://sacraadventures.com/en/" rel="canonical"');
    expect(html).toContain('data-translate-content="home_meta_description"');
  });

  test("cabalgata HTML has title, meta description and self canonical", async ({ request }) => {
    const html = await (await request.get("/en/actividades/cabal/")).text();
    expect(html).toMatch(/<title[^>]*>[^<]*Horseback Riding/i);
    expect(html).toMatch(/name="description"/);
    expect(html).toContain('data-translate-content="cabal_meta_description"');
    expect(html).toContain(
      'href="https://sacraadventures.com/en/actividades/cabal/" rel="canonical"'
    );
  });

  test("payment pages send noindex in HTML and are absent from the sitemap", async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    const pages = [
      "/Home/payment-success.html",
      "/Home/payment-failed.html",
      "/Home/payment-pending.html",
      "/Home/payment-return.html"
    ];
    for (const path of pages) {
      expect(xml).not.toContain(path);
      const html = await (await request.get(path)).text();
      expect(html, path).toMatch(
        /<meta[^>]*(?:name="robots"[^>]*content="noindex|content="noindex[^"]*"[^>]*name="robots")/i
      );
      const res = await request.get(path);
      expect(res.status(), path).toBe(200);
    }
  });

  test("switching language updates home and cabal metadata from the dictionary", async ({
    page
  }) => {
    await seedChosenLanguage(page, "en");
    await openHome(page);
    await page.locator('header .lang-btn[data-lang="es"]').click();
    await page.waitForURL(/\/es\/(?:\?.*)?(?:#.*)?$/);
    await expect(page).toHaveTitle(/Excursiones y experiencias en Colonia del Sacramento/);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /Reservá tours y experiencias en Colonia del Sacramento/
    );

    await openCabal(page, "es");
    await page.locator('header .lang-btn[data-lang="pt"]').click();
    await page.waitForURL(/\/pt\/actividades\/cabal\/?$/);
    await expect(page).toHaveTitle(/Cavalgada em Colonia del Sacramento/);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /Cavalgadas guiadas em Colonia del Sacramento/
    );
  });
});
