/** One-shot source HTML prep for Block 4 stage 2. Safe to re-run. */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { load } from "cheerio";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONSENT = '<script src="/Home/tracking-consent.js?v=20261202consent"></script>';

export const STAGE2_PAGES = [
  { id: "asado-boat", titleKey: "asado_boat_doc_title", metaKey: "asado_boat_meta_description", h1Key: "asado_boat_hero" },
  { id: "asado-experience-montevideo", titleKey: "asado_mvd_doc_title", metaKey: "asado_mvd_meta_description", h1Key: "home_uruguay_asado_mvd_title" },
  { id: "barbot", titleKey: "barbot_tour_doc_title", metaKey: "barbot_tour_meta_description", h1Key: "barbot_tour_page_title" },
  { id: "barbot-brewpub", titleKey: "barbot_brewpub_doc_title", metaKey: "barbot_brewpub_meta_description", h1Key: "barbot_home_title" },
  { id: "bodega-boutique", titleKey: "bodega_boutique_doc_title", metaKey: "bodega_boutique_meta_description", h1Key: "bodega_boutique_experience_name" },
  { id: "bruma", titleKey: "bruma_doc_title", metaKey: "bruma_meta_description", h1Key: "bruma_home_title" },
  { id: "candombe", titleKey: "candombe_doc_title", metaKey: "candombe_meta_description", h1Key: "candombe_title" },
  { id: "chivito", titleKey: "chivito_doc_title", metaKey: "chivito_meta_description", h1Key: "home_chivito_title" },
  { id: "colonia-wellness", titleKey: "wellness_doc_title", metaKey: "wellness_meta_description", h1Key: "wellness_title" },
  { id: "experiencia-bodega", titleKey: "exp_bodega_doc_title", metaKey: "exp_bodega_meta_description", h1Key: "exp_bodega_experience_name" },
  { id: "food1", titleKey: "food_doc_title", metaKey: "food_meta_description", h1Key: "food_experience_name" },
  { id: "fullday-colonia", titleKey: "fullday_colonia_doc_title", metaKey: "fullday_colonia_meta_description", h1Key: "fullday_colonia_page_title" },
  { id: "fullday-punta", titleKey: "fullday_punta_doc_title", metaKey: "fullday_punta_meta_description", h1Key: "home_uruguay_punta_title" },
  { id: "golden-mile", titleKey: "golden_mile_doc_title", metaKey: "golden_mile_meta_description", h1Key: "golden_mile_page_title" },
  { id: "golfcart", titleKey: "golfcart_doc_title", metaKey: "golfcart_meta_description", h1Key: "golfcart_page_title" },
  { id: "historic-lasliebres", titleKey: "hist_lieb_doc_title", metaKey: "hist_lieb_meta_description", h1Key: "hist_lieb_page_experience_name" },
  { id: "lasliebres", titleKey: "liebres_doc_title", metaKey: "liebres_meta_description", h1Key: "liebres_experience_name" },
  { id: "lasliebres-dining", titleKey: "liebres_dining_doc_title", metaKey: "liebres_dining_meta_description", h1Key: "liebres_dining_experience_name" },
  { id: "legado", titleKey: "legado_doc_title", metaKey: "legado_meta_description", h1Key: "legado_experience_name" },
  { id: "montevideo-ciudad-vieja", titleKey: "mvd_walking_doc_title", metaKey: "mvd_walking_meta_description", h1Key: "home_uruguay_mvd_title" },
  { id: "montevideo-city-tour", titleKey: "mvd_city_doc_title", metaKey: "mvd_city_meta_description", h1Key: "home_uruguay_mvd_city_title" },
  { id: "night-walkingtour", titleKey: "night_walking_doc_title", metaKey: "night_walking_meta_description", h1Key: "night_walking_page_title" },
  { id: "plaza1", titleKey: "plaza_doc_title", metaKey: "plaza_meta_description", h1Key: "plaza_page_experience_name" },
  { id: "private-walkingtour", titleKey: "private_walking_doc_title", metaKey: "private_walking_meta_description", h1Key: "private_walking_page_title" },
  { id: "quinton", titleKey: "quinton_doc_title", metaKey: "quinton_meta_description", h1Key: "quinton_experience_name" },
  { id: "romantic", titleKey: "romantic_doc_title", metaKey: "romantic_meta_description", h1Key: "romantic_title" },
  { id: "s34-gin", titleKey: "s34_doc_title", metaKey: "s34_meta_description", h1Key: "s34_page_title" },
  { id: "sio", titleKey: "sio_doc_title", metaKey: "sio_meta_description", h1Key: "sio_hero_h1" },
  { id: "sunset-boat", titleKey: "sunset_boat_doc_title", metaKey: "sunset_boat_meta_description", h1Key: "sunset_boat_hero" },
  { id: "traslado-plaza-letras", titleKey: "traslado_plaza_letras_page_title", metaKey: "traslado_plaza_letras_meta_description", h1Key: "traslado_plaza_letras_page_title" },
  { id: "vinos", titleKey: "vinos_doc_title", metaKey: "vinos_meta_description", h1Key: "vinos_experience_name" },
  { id: "walking-asado", titleKey: "walking_asado_doc_title", metaKey: "walking_asado_meta_description", h1Key: "walking_asado_hero" },
  { id: "walking-charco", titleKey: "walking_charco_doc_title", metaKey: "walking_charco_meta_description", h1Key: "walking_charco_experience_name" }
];

function stripTracking($) {
  $("script").each((_, el) => {
    const src = ($(el).attr("src") || "").toLowerCase();
    const html = $(el).html() || "";
    if (src.includes("googletagmanager.com/gtag") || src.includes("meta-pixel.js")) {
      $(el).remove();
      return;
    }
    if (/function gtag\s*\(/.test(html) && /dataLayer/.test(html)) $(el).remove();
  });
  $("noscript").each((_, el) => {
    if (($(el).html() || "").includes("facebook.com/tr")) $(el).remove();
  });
  $("head")
    .contents()
    .filter(function () {
      return this.type === "comment" && /Google tag|Meta Pixel/i.test(this.data || "");
    })
    .remove();
}

function ensureConsent($) {
  if ($('script[src*="tracking-consent.js"]').length) return;
  const head = $("head");
  head.append(`\n${CONSENT}\n`);
}

function ensureTitle($, page, fallback) {
  let title = $("title").first();
  if (!title.length) {
    headInsert($, `<title data-translate="${page.titleKey}">${fallback}</title>`);
    return;
  }
  if (!title.attr("data-translate")) title.attr("data-translate", page.titleKey);
  const text = title.text().trim();
  if (!text || text === "...") title.text(fallback);
}

function headInsert($, html) {
  const charset = $("meta[charset]").first();
  if (charset.length) charset.after(html);
  else $("head").prepend(html);
}

function ensureMeta($, page, fallback) {
  let meta = $('meta[name="description"]').first();
  if (!meta.length) {
    const title = $("title").first();
    const tag = `<meta content="${fallback.replace(/"/g, "&quot;")}" data-translate-content="${page.metaKey}" name="description"/>`;
    if (title.length) title.after(tag);
    else headInsert($, tag);
    return;
  }
  if (!meta.attr("data-translate-content")) meta.attr("data-translate-content", page.metaKey);
}

function ensureH1($, page, fallback) {
  const existing = $("h1").first();
  if (existing.length) {
    if (!existing.attr("data-translate")) existing.attr("data-translate", page.h1Key);
    return;
  }
  const h1 = `<h1 class="experience-page-h1" data-translate="${page.h1Key}">${fallback}</h1>`;
  const content = $("section.coffee-content, section.romantic-content").first();
  if (content.length) {
    content.prepend(h1);
    return;
  }
  const about = $("h2").first();
  if (about.length) {
    about.before(h1);
    return;
  }
  $("body").prepend(h1);
}

function patchFile(page) {
  const file = path.join(ROOT, "Actividades", `${page.id}.html`);
  const raw = fs.readFileSync(file, "utf8");
  const $ = load(raw, { decodeEntities: false });
  stripTracking($);
  ensureConsent($);
  if (!$('script[src*="i18n-stage2-seo.js"]').length) {
    const indexJs = $('script[src*="index.js"]').first();
    if (indexJs.length) {
      indexJs.before('<script src="/Home/i18n-stage2-seo.js?v=20261203s2"></script>\n');
    }
  }
  const fallbackTitle = $("title").text().trim() || page.id;
  const fallbackH1 = $("h1").first().text().trim() || fallbackTitle.replace(/\s*\|.*$/, "");
  const fallbackMeta =
    $('meta[name="description"]').attr("content") ||
    fallbackH1;
  ensureTitle($, page, fallbackTitle === "..." ? fallbackH1 : fallbackTitle);
  ensureMeta($, page, fallbackMeta);
  ensureH1($, page, fallbackH1);
  fs.writeFileSync(file, $.html(), "utf8");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  for (const page of STAGE2_PAGES) patchFile(page);
  console.log(`apply-stage2-html: patched ${STAGE2_PAGES.length} pages`);
}
