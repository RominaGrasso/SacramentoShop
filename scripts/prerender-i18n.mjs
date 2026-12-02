import fs from "fs";
import path from "path";
import vm from "vm";
import { load } from "cheerio";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ORIGIN = "https://sacraadventures.com";
const LANGS = ["en", "es", "pt"];
const OUT_DIRS = LANGS.map((lang) => path.join(ROOT, lang));

const ATTR_MAP = [
  ["data-translate", "text"],
  ["data-translate-html", "html"],
  ["data-translate-content", "content"],
  ["data-translate-title", "title"],
  ["data-translate-alt", "alt"],
  ["data-translate-placeholder", "placeholder"],
  ["data-translate-aria-label", "aria-label"]
];

function loadTranslations() {
  const indexSrc = fs.readFileSync(path.join(ROOT, "Home/index.js"), "utf8");
  const start = indexSrc.indexOf("const translations = {");
  const end = indexSrc.indexOf("window.__SACRAMENTO_TRANSLATIONS = translations");
  if (start < 0 || end < 0) {
    throw new Error("Could not extract translations from Home/index.js");
  }
  const paquetes = fs.readFileSync(path.join(ROOT, "Home/paquetes-i18n.js"), "utf8");
  const sandbox = { window: {}, console };
  vm.runInNewContext(
    `${paquetes}\n${indexSrc.slice(start, end)}\nwindow.__translations = translations;`,
    sandbox
  );
  const translations = sandbox.window.__translations;
  const pack = sandbox.window.__SACRAMENTO_PACKAGES_I18N__;
  if (pack) {
    for (const lang of LANGS) {
      Object.assign(translations[lang], pack[lang] || {});
    }
  }
  return translations;
}

function rmGenerated() {
  for (const dir of OUT_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function collectKeys($) {
  const keys = [];
  for (const [attr] of ATTR_MAP) {
    $(`[${attr}]`).each((_, el) => {
      const key = $(el).attr(attr);
      if (key) keys.push({ attr, key });
    });
  }
  return keys;
}

function applyTranslations($, dict, missing, lang) {
  for (const [attr, mode] of ATTR_MAP) {
    $(`[${attr}]`).each((_, el) => {
      const key = $(el).attr(attr);
      if (!key) return;
      if (!Object.prototype.hasOwnProperty.call(dict, key)) {
        missing.push({ lang, attr, key });
        return;
      }
      const value = dict[key];
      if (mode === "text") $(el).text(value);
      else if (mode === "html") $(el).html(value);
      else $(el).attr(mode, value);
    });
  }
}

function absolutize(url, from) {
  if (!url) return url;
  const trimmed = String(url).trim();
  if (
    !trimmed ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("#")
  ) {
    return trimmed;
  }
  const hashIdx = trimmed.indexOf("#");
  const hash = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
  const noHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const qIdx = noHash.indexOf("?");
  const query = qIdx >= 0 ? noHash.slice(qIdx) : "";
  let pathname = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
  pathname = pathname.replace(/\\/g, "/");

  if (pathname.startsWith("/")) return pathname + query + hash;

  while (pathname.startsWith("../")) {
    pathname = pathname.slice(3);
  }
  if (pathname.startsWith("./")) pathname = pathname.slice(2);

  if (
    pathname.startsWith("Home/") ||
    pathname.startsWith("Styles/") ||
    pathname.startsWith("Assets/") ||
    pathname.startsWith("Actividades/") ||
    pathname.startsWith("paquetes/")
  ) {
    return "/" + pathname + query + hash;
  }

  if (!pathname.includes("/")) {
    if (from === "home") return "/Home/" + pathname + query + hash;
    if (from === "cabal") return "/Actividades/" + pathname + query + hash;
  }
  return "/" + pathname + query + hash;
}

function rewriteCssUrls(css, from) {
  if (!css) return css;
  return String(css).replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, quote, raw) => {
    const next = absolutize(raw, from);
    return `url(${quote}${next}${quote})`;
  });
}

function rewriteUrls($, lang, from) {
  $("style").each((_, el) => {
    const css = $(el).html();
    if (css) $(el).html(rewriteCssUrls(css, from));
  });
  $("[style]").each((_, el) => {
    const css = $(el).attr("style");
    if (css) $(el).attr("style", rewriteCssUrls(css, from));
  });

  const attrs = ["href", "src", "srcset", "poster", "data-src"];
  $("a, link, script, img, source, use, video, audio, iframe").each((_, el) => {
    const node = $(el);
    for (const attr of attrs) {
      const val = node.attr(attr);
      if (!val) continue;
      if (attr === "srcset") {
        const next = val
          .split(",")
          .map((part) => {
            const bits = part.trim().split(/\s+/);
            bits[0] = absolutize(bits[0], from);
            return bits.join(" ");
          })
          .join(", ");
        node.attr("srcset", next);
        continue;
      }
      node.attr(attr, absolutize(val, from));
    }
  });

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") || "";
    if (/\/Actividades\/cabal\.html(?:$|[?#])/i.test(href) || /\/cabal\.html(?:$|[?#])/i.test(href)) {
      $(el).attr("href", `/${lang}/actividades/cabal/`);
    } else if (/\/Home\/index\.html(?:$|[?#])/i.test(href)) {
      $(el).attr("href", `/${lang}/`);
    }
  });

  if (!$('script[src*="whatsapp-float-ui.js"]').length) {
    $("body").append('<script src="/Home/whatsapp-float-ui.js?v=20260720wa1"></script>');
  }
}

function stripSeoLinks($) {
  $('link[rel="canonical"]').remove();
  $('link[rel="alternate"][hreflang]').remove();
}

function injectSeo($, canonical, alternates, xDefault) {
  const head = $("head");
  head.prepend(
    `<base href="/"/>` +
      `<link href="${canonical}" rel="canonical"/>` +
      alternates
        .map(([hl, href]) => `<link href="${href}" hreflang="${hl}" rel="alternate"/>`)
        .join("") +
      `<link href="${xDefault}" hreflang="x-default" rel="alternate"/>`
  );
}

function setLang($, lang) {
  $("html").attr("lang", lang);
}

function writeHtml(filePath, html) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, html, "utf8");
}

function prerenderPage({ source, from, lang, dict, missing, pageKind }) {
  const html = fs.readFileSync(source, "utf8");
  const $ = load(html, { decodeEntities: false });
  applyTranslations($, dict, missing, lang);
  rewriteUrls($, lang, from);
  stripSeoLinks($);
  setLang($, lang);

  const canonical =
    pageKind === "home"
      ? `${ORIGIN}/${lang}/`
      : `${ORIGIN}/${lang}/actividades/cabal/`;
  const alternates =
    pageKind === "home"
      ? LANGS.map((l) => [l, `${ORIGIN}/${l}/`])
      : LANGS.map((l) => [l, `${ORIGIN}/${l}/actividades/cabal/`]);
  const xDefault =
    pageKind === "home" ? `${ORIGIN}/` : `${ORIGIN}/en/actividades/cabal/`;
  injectSeo($, canonical, alternates, xDefault);

  const out =
    pageKind === "home"
      ? path.join(ROOT, lang, "index.html")
      : path.join(ROOT, lang, "actividades", "cabal", "index.html");
  writeHtml(out, $.html());
  return collectKeys($).length;
}

function main() {
  const translations = loadTranslations();
  const missing = [];
  rmGenerated();

  const homeSrc = path.join(ROOT, "Home/index.html");
  const cabalSrc = path.join(ROOT, "Actividades/cabal.html");

  for (const lang of LANGS) {
    const dict = translations[lang] || {};
    prerenderPage({
      source: homeSrc,
      from: "home",
      lang,
      dict,
      missing,
      pageKind: "home"
    });
    prerenderPage({
      source: cabalSrc,
      from: "cabal",
      lang,
      dict,
      missing,
      pageKind: "cabal"
    });
  }

  const uniqueMissing = [];
  const seen = new Set();
  for (const row of missing) {
    const id = `${row.lang}:${row.attr}:${row.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    uniqueMissing.push(row);
  }

  if (uniqueMissing.length) {
    console.warn(`prerender-i18n: ${uniqueMissing.length} missing translation keys`);
    for (const row of uniqueMissing.slice(0, 50)) {
      console.warn(`  [${row.lang}] ${row.attr} ${row.key}`);
    }
  } else {
    console.log("prerender-i18n: no missing keys in Home + cabalgata templates");
  }
  console.log("prerender-i18n: wrote en/, es/, pt/ for Home and cabalgata");
}

main();
