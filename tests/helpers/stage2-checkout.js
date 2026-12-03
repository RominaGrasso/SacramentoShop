const { expect } = require("@playwright/test");

const DATE_RULES = {
  "bodega-boutique": { selector: "#bookingVisitDateBodegaBoutique", blockedWeekdays: [1, 2] },
  "experiencia-bodega": { selector: "#bookingVisitDateExpBodega", blockedWeekdays: [1, 2, 3, 4] },
  "sunset-boat": { selector: "#bookingVisitDate", weekendsOnly: true },
  barbot: { selector: "#bookingVisitDate", weekendsOnly: true },
  "barbot-brewpub": { selector: "#bookingVisitDate", blockedWeekdays: [1] },
  "golden-mile": { selector: "#bookingVisitDateGoldenMile", blockedWeekdays: [0, 1, 2, 3] }
};

function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextValidDate({ weekendsOnly, blockedWeekdays } = {}) {
  const d = new Date();
  d.setDate(d.getDate() + 3);
  for (let i = 0; i < 21; i += 1) {
    const day = d.getDay();
    const blocked = Array.isArray(blockedWeekdays) && blockedWeekdays.includes(day);
    const weekendOk = !weekendsOnly || day === 0 || day === 6;
    if (!blocked && weekendOk) return isoDate(d);
    d.setDate(d.getDate() + 1);
  }
  return isoDate(d);
}

async function setVisitDate(page, slug) {
  const rule = DATE_RULES[slug];
  const value = nextValidDate(rule);
  await page.evaluate(
    ({ selectorHint, value: iso }) => {
      const nodes = [
        selectorHint ? document.querySelector(selectorHint) : null,
        ...document.querySelectorAll("input[type='date']")
      ];
      nodes.filter(Boolean).forEach((input) => {
        input.value = iso;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    },
    { selectorHint: rule?.selector || "", value }
  );
  return value;
}

async function checkFirst(page, selector) {
  const loc = page.locator(selector).first();
  if (await loc.count()) await loc.check({ force: true });
}

async function fillCheapestRadios(page) {
  await page.evaluate(() => {
    const popup =
      document.querySelector(".popup-overlay.active") ||
      document.querySelector('[id^="popup"].active');
    if (!popup) return;
    const skip = /guide|transport|traslado|transfer|extra|mate/i;
    const groups = new Map();
    popup.querySelectorAll('input[type="radio"]').forEach((radio) => {
      if (!groups.has(radio.name)) groups.set(radio.name, []);
      groups.get(radio.name).push(radio);
    });
    groups.forEach((radios, name) => {
      if (skip.test(name)) {
        const none = radios.find((r) => /^(no|false|0|none|without)$/i.test(r.value));
        if (none) {
          none.checked = true;
          none.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return;
      }
      const cheapest = radios.find((r) =>
        /copas_5$|opt1|standard|anita_1|up_to_3|degustacion/i.test(r.value)
      );
      const pick = cheapest || radios[0];
      pick.checked = true;
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    popup.querySelectorAll('input[type="checkbox"]').forEach((box) => {
      if (skip.test(box.name || "") || skip.test(box.id || "")) {
        box.checked = false;
        return;
      }
      if (/side|starter|main|drink|pref/i.test(box.name || "") && !box.checked) {
        const already = popup.querySelector(`input[name="${box.name}"]:checked`);
        if (!already) {
          box.checked = true;
          box.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
    });
    popup.querySelectorAll("select").forEach((select) => {
      const opt = [...select.options].find((o) => o.value && !o.disabled);
      if (opt) {
        select.value = opt.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  });
}

async function completeStepper(page, nextSelector) {
  const select = page.locator(".exp-bodega-step-select").first();
  if (await select.count()) await select.click({ force: true });
  const next = page.locator(nextSelector);
  for (let i = 0; i < 4; i += 1) {
    if (!(await next.isVisible())) break;
    await next.click({ force: true });
  }
}

async function fillOpenPopup(page, slug) {
  if (slug === "experiencia-bodega") await completeStepper(page, "#expBodegaStepNext");
  if (slug === "bodega-boutique") await completeStepper(page, "#bodegaBoutiqueStepNext");
  if (slug === "quinton") {
    await checkFirst(page, 'input[name="quinton_package"][value="opt1"]');
    const next = page.locator("#quintonPackageNext");
    if (await next.isVisible()) await next.click({ force: true });
  }
  if (slug === "vinos") await checkFirst(page, 'input[name="packageId"][value="copas_5"]');
  if (slug === "golfcart") await checkFirst(page, 'input[name="packageId"][value="up_to_3"]');
  if (slug === "plaza1") await checkFirst(page, 'input[value="anita_1"], input[name*="plaza"][value="anita_1"]');
  if (slug === "asado-boat") {
    await checkFirst(page, 'input[name="asadoMenuTier"][value="standard"]');
    await checkFirst(page, 'input[name="asado_std_side"]');
    await checkFirst(page, 'input[name="asadoBoatOrderTime"]');
  }
  if (slug === "plaza1") {
    const plazaNext = page.locator("#plazaAnitaTimeNext");
    if (await plazaNext.count()) await plazaNext.click({ force: true });
    await checkFirst(page, 'input[name="plazaAnitaPackage"][value="anita_1"]');
  }
  if (slug === "golfcart") {
    await checkFirst(page, 'input[name="packageId"][value="up_to_3"]');
    const golfcartNext = page.locator("#golfcartNextBtn");
    if (await golfcartNext.count()) await golfcartNext.click({ force: true });
    await checkFirst(page, 'input[name="golfcartStartTime"]');
  }
  if (slug === "lasliebres-dining") {
    const diningPopup = page.locator(".popup-overlay.active").first();
    await diningPopup.locator("[data-dining-continue]").click();
    const lunch = diningPopup.locator('input[name="packageId"][value="lunch_vinedo"]');
    await expect(lunch).toBeVisible();
    await expect(lunch).toBeEnabled();
    await lunch.check();
  }
  if (slug === "walking-charco") {
    await checkFirst(page, 'input[name="walkingCharcoLang"]');
  }
  await fillCheapestRadios(page);
}

async function savePopup(page, slug) {
  if (slug === "quinton") {
    await page.locator("#saveMenuQuinton").click();
    return;
  }
  if (slug === "lasliebres-dining") {
    await page.locator("[id='saveMenurestaurante boutiqueDining']").click();
    return;
  }
  if (slug === "walking-charco") {
    await page.locator("#saveMenuWalkingCharco").click();
    await page.locator("#walkingCharcoGuestsConfirm").click({ timeout: 8_000 });
    return;
  }
  const save = page.locator(
    "#saveMenuWalkingCharco, #saveMenuGolfcart, #savePlazaAnita, [id='saveMenurestaurante boutiqueDining'], #saveMenuAsado, #saveMenuGoldenMile, #saveMenuVinos, #saveMenuExpBodega, #saveMenuBodegaBoutique, #saveMenu, [id^='save']:visible"
  ).first();
  if (await save.count()) await save.click({ force: true });
  const confirm = page.locator("[id$='GuestsConfirm']");
  if (await confirm.first().isVisible({ timeout: 4000 }).catch(() => false)) {
    await confirm.first().click();
  }
}

async function clickBook(page, bookSelector) {
  const popupPromise = page.waitForEvent("popup", { timeout: 3_000 }).catch(() => null);
  const book = page.locator("#bookWithOrder, #bookRomanticWithOrder, a.total-btn").first();
  if (await book.isVisible().catch(() => false)) {
    await book.click({ force: true });
  } else {
    await page.locator(bookSelector).first().click({ force: true });
  }
  await popupPromise;
}

async function completeLowestCheckout(page, { slug, create, book }) {
  await setVisitDate(page, slug);
  await page.locator(create).first().click();
  await page.locator(".popup-overlay.active").first().waitFor({ state: "visible", timeout: 10_000 });
  await fillOpenPopup(page, slug);
  await savePopup(page, slug);
  if (slug === "quinton") {
    const addGuest = page.locator("#addGuestBtn, #createMenuBtnQuinton").first();
    if (await addGuest.count()) await addGuest.click({ force: true });
    await fillOpenPopup(page, slug);
    await savePopup(page, slug);
  }
  await clickBook(page, book);
}

async function expectMockedCheckout(capture, expected) {
  await expect.poll(() => capture.resolvePosts.length, { timeout: 15_000 }).toBeGreaterThan(0);
  const post = capture.resolvePosts[0];
  expect(post.url).toMatch(/\/api\/payments\/resolve/);
  expect(post.url).not.toMatch(/plexo/i);
  expect(post.payload).toMatchObject({
    experience: expected.experience,
    amount: expected.amount,
    currency: expected.currency
  });
  if (expected.people != null) {
    expect(post.payload.people).toBe(expected.people);
  }
}

async function stubCheckoutHost(page) {
  await page.route(/checkout\.example\.test/i, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/plain", body: "mocked-checkout" });
  });
}

module.exports = {
  completeLowestCheckout,
  expectMockedCheckout,
  stubCheckoutHost
};
