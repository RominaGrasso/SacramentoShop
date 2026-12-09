const { test, expect } = require("./fixtures");
const {
  seedLanguagePreference,
  dismissWelcomeIfPresent,
  installTrackingProbe,
  readTrackingLog
} = require("./helpers/site");

const BUQUEBUS_URL = "https://www.buquebus.com/int";
const MAGICA = "Colonia Mágica | Merienda + Tour Nocturno por Barrio Histórico";
const TRADICIONAL = "Colonia Tradicional | Taller Candombe + Vinoteca";

const COPY = {
  en: {
    title: "Colonia getaways with Buquebus",
    cta: "Book on Buquebus",
    modalTitle: "How to book your getaway?",
    continue: "Continue to Buquebus",
    modalStep2: "Select the «Day Tours» option.",
    xsell: "Travelling from Buenos Aires?",
    ship: "China Zorrilla · 100% electric",
    seeMore: "See more about the package",
    seeLess: "See less"
  },
  es: {
    title: "Escapadas a Colonia con Buquebus",
    cta: "Reservar en Buquebus",
    modalTitle: "¿Cómo reservar tu escapada?",
    continue: "Continuar a Buquebus",
    modalStep2: "Seleccioná la opción «Day Tours».",
    xsell: "¿Viajás desde Buenos Aires?",
    ship: "China Zorrilla · 100% eléctrico",
    seeMore: "Ver más sobre el paquete",
    seeLess: "Ver menos"
  },
  pt: {
    title: "Escapadas a Colônia com Buquebus",
    cta: "Reservar na Buquebus",
    modalTitle: "Como reservar sua escapada?",
    continue: "Continuar para Buquebus",
    modalStep2: "Selecione a opção «Day Tours».",
    xsell: "Você viaja de Buenos Aires?",
    ship: "China Zorrilla · 100% elétrico",
    seeMore: "Ver mais sobre o pacote",
    seeLess: "Ver menos"
  }
};

function buquebusEvents(log) {
  return log.filter((row) => {
    const payload = row.args && row.args[0];
    const name = payload && payload[1];
    return row.source === "dataLayer" && String(name || "").startsWith("buquebus_");
  });
}

async function openLocalized(page, path, { lang = "en", cookies = "accepted" } = {}) {
  await seedLanguagePreference(page, { lang, chosen: true, cookies });
  await page.goto(path);
  await dismissWelcomeIfPresent(page);
}

async function openHome(page, options = {}) {
  const lang = options.lang || "en";
  await openLocalized(page, `/${lang}/`, options);
}

async function stubBuquebus(page) {
  await page.route("https://www.buquebus.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!DOCTYPE html><html><body>buquebus-stub</body></html>"
    });
  });
}

test.describe("Buquebus packages", () => {
  test("home shows both packages without Sacramento prices or checkout", async ({ page }) => {
    await openHome(page);
    const section = page.locator("#buquebus-escapadas");
    await expect(section).toBeVisible();
    await expect(page.locator("#buquebus-card-magica h3")).toHaveText(MAGICA);
    await expect(page.locator("#buquebus-card-tradicional h3")).toHaveText(TRADICIONAL);
    await expect(section).not.toContainText(/USD|\bUS\$|\b\$\s*\d/i);
    await expect(section.locator("[data-buquebus-package]")).toHaveCount(2);
    await expect(section.locator("a[href*='checkout'], [data-add-to-cart]")).toHaveCount(0);
    await expect(page.locator("#buquebus-escapadas img[src*='buquebuslogo']")).toHaveCount(0);
    await expect(page.locator(".buquebus-section__hero img")).toHaveAttribute(
      "src",
      /chinaz1\.webp/
    );
    await expect(page.locator("#buquebus-card-magica img").first()).toHaveAttribute(
      "src",
      /nocturno3\.jpeg/
    );
    await expect(page.locator("#buquebus-card-tradicional img").first()).toHaveAttribute(
      "src",
      /cando1\.jpeg/
    );
    const order = await page.evaluate(() =>
      ["uruguay-destinations", "buquebus-escapadas", "home-lodging", "experiences"].map((id) => {
        const el = document.getElementById(id);
        return el ? el.getBoundingClientRect().top : null;
      })
    );
    expect(order.every((top) => typeof top === "number")).toBe(true);
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    expect(order[2]).toBeLessThan(order[3]);
  });

  for (const lang of ["en", "es", "pt"]) {
    test(`translates the home section in ${lang} and keeps commercial names`, async ({ page }) => {
      await openHome(page, { lang });
      const copy = COPY[lang];
      await expect(page.locator("#buquebus-title")).toHaveText(copy.title);
      await expect(page.locator("#buquebus-card-magica [data-buquebus-package]")).toHaveText(copy.cta);
      await expect(page.locator("#buquebus-card-magica h3")).toHaveText(MAGICA);
      await expect(page.locator("#buquebus-card-tradicional h3")).toHaveText(TRADICIONAL);
      await expect(page.locator(".buquebus-section__hero img")).toHaveAttribute("alt", /.+/);
      await expect(page.locator(".buquebus-section__hero img")).toHaveAttribute(
        "alt",
        /China Zorrilla/
      );
      await expect(page.locator(".buquebus-section__hero-caption")).toHaveText(copy.ship);
      await expect(page.locator("#buquebus-card-magica .card-description")).toContainText(
        /China Zorrilla/
      );
      await expect(page.locator("#buquebus-card-magica .buquebus-card__includes li").first()).toContainText(
        /China Zorrilla/
      );
      await expect(page.locator("#buquebus-card-tradicional .buquebus-card__includes li").first()).toContainText(
        /China Zorrilla/
      );
      await expect(page.locator("#buquebus-more-magica .buquebus-card__more-label-more")).toHaveText(
        copy.seeMore
      );
      await expect(page.locator("#buquebus-more-magica")).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator("#buquebus-card-magica img").first()).toHaveAttribute("alt", /.+/);
    });
  }

  test("package includes start collapsed and expand independently", async ({ page }) => {
    await openHome(page, { lang: "es" });
    await page.setViewportSize({ width: 1280, height: 800 });
    const magicaMore = page.locator("#buquebus-more-magica");
    const tradicionalMore = page.locator("#buquebus-more-tradicional");
    await expect(magicaMore.locator(".buquebus-card__more-label-more")).toHaveText(COPY.es.seeMore);
    await expect(magicaMore).toHaveAttribute("aria-expanded", "false");
    await expect(magicaMore).toHaveAttribute("aria-controls", "buquebus-panel-magica");
    await expect(page.locator("#buquebus-panel-magica")).toHaveAttribute("aria-hidden", "true");
    await expect
      .poll(async () =>
        page.locator("#buquebus-panel-magica").evaluate((el) => el.getBoundingClientRect().height)
      )
      .toBeLessThan(2);
    await expect(page.locator("#buquebus-card-magica .buquebus-card__includes li").first()).toHaveCount(1);

    const before = await page.evaluate(() => {
      const magica = document.getElementById("buquebus-card-magica");
      const tradicional = document.getElementById("buquebus-card-tradicional");
      return {
        magicaH: magica.getBoundingClientRect().height,
        tradicionalH: tradicional.getBoundingClientRect().height,
        ctaDelta: Math.abs(
          magica.querySelector(".card-buttons").getBoundingClientRect().top -
            tradicional.querySelector(".card-buttons").getBoundingClientRect().top
        )
      };
    });
    expect(before.ctaDelta).toBeLessThanOrEqual(2);

    await magicaMore.click();
    await expect(magicaMore.locator(".buquebus-card__more-label-less")).toHaveText(COPY.es.seeLess);
    await expect(magicaMore).toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(async () =>
        page.locator("#buquebus-panel-magica").evaluate((el) => el.getBoundingClientRect().height)
      )
      .toBeGreaterThan(40);
    await expect(page.locator("#buquebus-panel-magica")).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator("#buquebus-card-magica .buquebus-card__includes-title")).toBeVisible();
    await expect(tradicionalMore).toHaveAttribute("aria-expanded", "false");
    await expect
      .poll(async () =>
        page
          .locator("#buquebus-panel-tradicional")
          .evaluate((el) => el.getBoundingClientRect().height)
      )
      .toBeLessThan(2);

    const afterOne = await page.evaluate(() => {
      const magica = document.getElementById("buquebus-card-magica");
      const tradicional = document.getElementById("buquebus-card-tradicional");
      return {
        magicaH: magica.getBoundingClientRect().height,
        tradicionalH: tradicional.getBoundingClientRect().height
      };
    });
    expect(afterOne.magicaH).toBeGreaterThan(before.magicaH + 40);
    expect(afterOne.tradicionalH).toBeLessThanOrEqual(before.tradicionalH + 8);

    await tradicionalMore.click();
    await expect(tradicionalMore.locator(".buquebus-card__more-label-less")).toHaveText(
      COPY.es.seeLess
    );
    await expect(page.locator("#buquebus-card-tradicional .buquebus-card__includes-title")).toBeVisible();

    await magicaMore.click();
    await expect(magicaMore.locator(".buquebus-card__more-label-more")).toHaveText(COPY.es.seeMore);
    await expect
      .poll(async () =>
        page.locator("#buquebus-panel-magica").evaluate((el) => el.getBoundingClientRect().height)
      )
      .toBeLessThan(2);
    await expect(page.locator("#buquebus-card-tradicional .buquebus-card__includes-title")).toBeVisible();
  });

  test("opens matching instructions, closes, and restores focus", async ({ page }) => {
    await openHome(page, { lang: "es" });
    const trigger = page.locator("#buquebus-card-magica [data-buquebus-package]");
    await trigger.click();
    const modal = page.locator("#buquebusBookingModal");
    await expect(modal).toBeVisible();
    await expect(page.locator("#buquebusModalTitle")).toHaveText(COPY.es.modalTitle);
    await expect(page.locator("#buquebusModalPackage")).toHaveText(MAGICA);
    await expect(page.locator("#buquebusBookingModal ol li")).toHaveCount(5);
    await expect(page.locator("#buquebusBookingModal ol li").nth(1)).toHaveText(COPY.es.modalStep2);
    await expect(page.locator("#buquebusModalStep4")).toHaveText(`Buscá el paquete «${MAGICA}».`);
    await expect(page.locator("#buquebusModalContinue")).toHaveAttribute("href", BUQUEBUS_URL);
    await expect(page.locator(".buquebus-modal__note")).toContainText("tarifas");
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.locator("#buquebus-card-tradicional [data-buquebus-package]").click();
    await expect(modal).toBeVisible();
    await expect(page.locator("#buquebusModalPackage")).toHaveText(TRADICIONAL);
    await expect(page.locator("#buquebusModalStep4")).toHaveText(
      `Buscá el paquete «${TRADICIONAL}».`
    );
    await expect(page.locator("#buquebusModalStep4")).not.toContainText(MAGICA);
    await page.locator(".buquebus-modal__close").click();
    await expect(modal).toBeHidden();
  });

  test("continue opens Buquebus once and records a single consented GA4 event", async ({
    page
  }) => {
    await installTrackingProbe(page);
    await stubBuquebus(page);
    await openHome(page, { cookies: "accepted" });
    await page.locator("#buquebus-card-magica [data-buquebus-package]").click();
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#buquebusModalContinue").click();
    const popup = await popupPromise;
    expect(popup.url()).toContain("www.buquebus.com/int");
    await page.locator("#buquebusModalContinue").click();
    const events = buquebusEvents(await readTrackingLog(page));
    expect(events).toHaveLength(1);
    expect(events[0].args[0][1]).toBe("buquebus_colonia_magica_click");
    expect(events[0].args[0][2]).toMatchObject({
      language: "en",
      package_name: MAGICA
    });
    expect(String(events[0].args[0][2].page_origin)).toMatch(/^\/en\/?/);
  });

  test("does not fire Buquebus analytics when cookies were rejected", async ({ page }) => {
    await installTrackingProbe(page);
    await stubBuquebus(page);
    await openHome(page, { cookies: "rejected" });
    await page.locator("#buquebus-card-tradicional [data-buquebus-package]").click();
    const popupPromise = page.waitForEvent("popup");
    await page.locator("#buquebusModalContinue").click();
    await popupPromise;
    expect(buquebusEvents(await readTrackingLog(page))).toHaveLength(0);
  });

  test("desktop keeps two cards in one row and mobile stacks them", async ({ page }) => {
    await openHome(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    const magica = page.locator("#buquebus-card-magica");
    const tradicional = page.locator("#buquebus-card-tradicional");
    await magica.scrollIntoViewIfNeeded();
    const desktop = await magica.evaluate((el, otherSel) => {
      const other = document.querySelector(otherSel);
      const a = el.getBoundingClientRect();
      const b = other.getBoundingClientRect();
      return { sameRow: Math.abs(a.top - b.top) < 40, twoCols: a.right <= b.left + 2 };
    }, "#buquebus-card-tradicional");
    expect(desktop.sameRow).toBe(true);
    expect(desktop.twoCols).toBe(true);

    const badgeLayout = await page.evaluate(() => {
      const card = document.querySelector("#buquebus-card-magica .card-content");
      const badge = card.querySelector(".buquebus-card__badge");
      const cardBox = card.getBoundingClientRect();
      const badgeBox = badge.getBoundingClientRect();
      const style = getComputedStyle(badge);
      return {
        badgeWidth: badgeBox.width,
        cardWidth: cardBox.width,
        display: style.display,
        alignSelf: style.alignSelf,
        padding: style.padding,
        ctaDelta: Math.abs(
          document
            .querySelector("#buquebus-card-magica .card-buttons")
            .getBoundingClientRect().top -
            document
              .querySelector("#buquebus-card-tradicional .card-buttons")
              .getBoundingClientRect().top
        )
      };
    });
    expect(["inline-flex", "flex"]).toContain(badgeLayout.display);
    expect(["flex-start", "start", "flow-start"]).toContain(badgeLayout.alignSelf);
    expect(badgeLayout.badgeWidth).toBeLessThan(badgeLayout.cardWidth - 24);
    expect(badgeLayout.ctaDelta).toBeLessThanOrEqual(2);

    await page.setViewportSize({ width: 390, height: 844 });
    await tradicional.scrollIntoViewIfNeeded();
    const mobile = await magica.evaluate((el, otherSel) => {
      const other = document.querySelector(otherSel);
      const a = el.getBoundingClientRect();
      const b = other.getBoundingClientRect();
      return { stacked: b.top >= a.bottom - 2 };
    }, "#buquebus-card-tradicional");
    expect(mobile.stacked).toBe(true);
  });

  test("header and hamburger reach the section without hiding experience cards", async ({
    page
  }) => {
    await openHome(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("[data-buquebus-nav].nav-buquebus-header").click();
    await expect(page).toHaveURL(/\/en\/#buquebus-escapadas$/);
    await expect.poll(async () => {
      return page.locator("#buquebus-escapadas").evaluate((el) => {
        const top = el.getBoundingClientRect().top;
        return top >= -8 && top < 220;
      });
    }).toBe(true);

    await page.locator("#experiences .card").first().evaluate((el) => {
      el.dataset.__buquebusFilterProbe = el.style.display;
    });
    await page.locator(".menu-toggle").click();
    await page.locator(".hamburger-menu [data-buquebus-nav]").click();
    const hidden = await page.locator("#experiences .card").evaluateAll((cards) =>
      cards.filter((card) => card.style.display === "none").length
    );
    expect(hidden).toBe(0);
  });

  test("cross-sell on night tour and candombe opens the matching package", async ({ page }) => {
    await openLocalized(page, "/es/actividades/night-walkingtour/", { lang: "es" });
    await expect(page.locator(".buquebus-cross-sell h2")).toHaveText(COPY.es.xsell);
    await page.locator("[data-buquebus-package='magica']").click();
    await expect(page.locator("#buquebusModalPackage")).toHaveText(MAGICA);
    await page.keyboard.press("Escape");

    await page.goto("/es/actividades/candombe/");
    await dismissWelcomeIfPresent(page);
    await page.locator("[data-buquebus-package='tradicional']").click();
    await expect(page.locator("#buquebusModalPackage")).toHaveText(TRADICIONAL);
    await expect(page.locator("#bookNowBottomCandombe")).toBeVisible();
  });

  test("does not write Sacramento orders when opening the Buquebus modal", async ({ page }) => {
    await openHome(page);
    const before = await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => /order|cart|checkout/i.test(key))
        .sort()
        .map((key) => [key, localStorage.getItem(key)])
    );
    await page.locator("#buquebus-card-magica [data-buquebus-package]").click();
    await expect(page.locator("#buquebusBookingModal")).toBeVisible();
    const after = await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => /order|cart|checkout/i.test(key))
        .sort()
        .map((key) => [key, localStorage.getItem(key)])
    );
    expect(after).toEqual(before);
  });

  const VIEWPORTS = [
    { width: 375, height: 812 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 1440, height: 900 }
  ];

  for (const viewport of VIEWPORTS) {
    for (const lang of ["en", "es", "pt"]) {
      test(`layout ${viewport.width}px ${lang} has no overflow, broken images or console errors`, async ({
        page
      }) => {
        const consoleErrors = [];
        page.on("pageerror", (error) => consoleErrors.push(String(error)));
        page.on("console", (msg) => {
          if (msg.type() === "error") consoleErrors.push(msg.text());
        });
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await openHome(page, { lang });
        const section = page.locator("#buquebus-escapadas");
        await section.scrollIntoViewIfNeeded();
        await expect(section).toBeVisible();
        await expect(page.locator("#buquebus-title")).toHaveText(COPY[lang].title);
        await expect
          .poll(async () =>
            page.locator(".buquebus-section__hero img").evaluate((img) => img.naturalWidth)
          )
          .toBeGreaterThan(0);
        const metrics = await page.evaluate(() => {
          const broken = Array.from(document.querySelectorAll("#buquebus-escapadas img")).filter(
            (img) => !img.naturalWidth
          ).map((img) => img.getAttribute("src"));
          const headerLink = document.querySelector(".nav-buquebus-header");
          const headerStyle = headerLink ? getComputedStyle(headerLink).display : "none";
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            broken,
            headerDisplay: headerStyle,
            heroTop: document.querySelector(".buquebus-section__hero")?.getBoundingClientRect().top,
            magicaTop: document.getElementById("buquebus-card-magica")?.getBoundingClientRect().top,
            lodgingTop: document.getElementById("home-lodging")?.getBoundingClientRect().top
          };
        });
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        expect(metrics.broken).toEqual([]);
        expect(metrics.heroTop).toBeLessThan(metrics.magicaTop);
        expect(metrics.magicaTop).toBeLessThan(metrics.lodgingTop);
        const badgeFit = await page.evaluate(() => {
          return Array.from(document.querySelectorAll("#buquebus-escapadas .buquebus-card__badge")).map(
            (badge) => {
              const parent = badge.closest(".card-content");
              const badgeBox = badge.getBoundingClientRect();
              const parentBox = parent.getBoundingClientRect();
              const style = getComputedStyle(badge);
              return {
                display: style.display,
                widthRatio: badgeBox.width / parentBox.width,
                paddingLeft: style.paddingLeft,
                paddingRight: style.paddingRight
              };
            }
          );
        });
        expect(badgeFit.every((row) => row.display === "inline-flex" || row.display === "flex")).toBe(
          true
        );
        expect(badgeFit.every((row) => row.widthRatio < 0.92)).toBe(true);
        expect(badgeFit.every((row) => parseFloat(row.paddingLeft) >= 13)).toBe(true);
        if (viewport.width >= 768) {
          const ctaDelta = await page.evaluate(() => {
            const a = document.querySelector("#buquebus-card-magica .card-buttons");
            const b = document.querySelector("#buquebus-card-tradicional .card-buttons");
            return Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top);
          });
          expect(ctaDelta).toBeLessThanOrEqual(2);
        }
        if (viewport.width > 1100) {
          expect(metrics.headerDisplay).not.toBe("none");
        } else {
          expect(metrics.headerDisplay).toBe("none");
        }
        expect(consoleErrors.join("\n")).not.toMatch(/ReferenceError|TypeError/);
      });
    }
  }
});
