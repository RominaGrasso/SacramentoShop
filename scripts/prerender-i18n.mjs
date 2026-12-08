/**
 * Local / CI generator for gitignored `en/`, `es/`, and `pt/` HTML.
 *
 * Reuse: `npm run prerender` (this file). Do not commit those folders.
 * Live Server serves `/{lang}/` from disk; the Cursor rewrite server maps
 * those URLs to Home/index.html, so a stale prerender only shows up on
 * Live Server. Procedure: docs/local-prerender.md
 *
 * Also refreshes sitemap.xml, _redirects, and Home/i18n-catalog.js. That is
 * existing prerender behavior, not a production-architecture change.
 */
import fs from "fs";
import path from "path";
import vm from "vm";
import { load } from "cheerio";
import { fileURLToPath } from "url";
import {
  LANGS,
  ORIGIN,
  prerenderPages,
  canonicalUrl,
  hreflangAlternates,
  xDefaultUrl,
  sitemapXml,
  netlifyRedirectsFile,
  browserPayload
} from "./i18n-catalog.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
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
  const stage2 = fs.readFileSync(path.join(ROOT, "Home/i18n-stage2-seo.js"), "utf8");
  const sandbox = { window: {}, console };
  vm.runInNewContext(
    `${paquetes}\n${stage2}\n${indexSrc.slice(start, end)}\nwindow.__translations = translations;`,
    sandbox
  );
  const translations = sandbox.window.__translations;
  const pack = sandbox.window.__SACRAMENTO_PACKAGES_I18N__;
  if (pack) {
    for (const lang of LANGS) {
      Object.assign(translations[lang], pack[lang] || {});
    }
  }
  const extra = sandbox.window.__SACRAMENTO_STAGE2_SEO_I18N__;
  if (extra) {
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(extra[lang] || {})) {
        if (!String(translations[lang][key] || "").trim()) {
          translations[lang][key] = value;
        }
      }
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
      if (!Object.prototype.hasOwnProperty.call(dict, key) || !String(dict[key] || "").trim()) {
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
    return "/Actividades/" + pathname + query + hash;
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

function rewriteInternalNav($, lang, localizedPages) {
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") || "";
    let parsed;
    try {
      parsed = new URL(href, ORIGIN);
    } catch {
      return;
    }
    const path = parsed.pathname;
    for (const page of localizedPages) {
      const aliases = page.aliases || [];
      const key = path.replace(/\/+$/, "") || "/";
      const hit = aliases.some((alias) => (alias.replace(/\/+$/, "") || "/") === key);
      if (!hit) continue;
      const nextPath =
        page.kind === "home" ? `/${lang}/` : `/${lang}${page.localePath}`;
      $(el).attr("href", nextPath + parsed.search + parsed.hash);
      return;
    }
  });
}

function rewriteUrls($, lang, from, localizedPages) {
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

  rewriteInternalNav($, lang, localizedPages);

  if (!$('script[src*="i18n-catalog.js"]').length) {
    const langInit = $('script[src*="language-init.js"]').first();
    const tag = '<script src="/Home/i18n-catalog.js?v=20261203b4"></script>';
    if (langInit.length) langInit.before(tag);
    else $("body").append(tag);
  }
  if (!$('script[src*="i18n-stage2-seo.js"]').length) {
    const indexJs = $('script[src*="index.js"]').first();
    const tag = '<script src="/Home/i18n-stage2-seo.js?v=20261203s2"></script>';
    if (indexJs.length) indexJs.before(tag);
  }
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

function outFile(page, lang) {
  if (page.kind === "home") return path.join(ROOT, lang, "index.html");
  const parts = page.localePath.split("/").filter(Boolean);
  return path.join(ROOT, lang, ...parts, "index.html");
}

function prerenderPage({ page, lang, dict, missing, localizedPages }) {
  const source = path.join(ROOT, page.source);
  const html = fs.readFileSync(source, "utf8");
  const $ = load(html, { decodeEntities: false });
  applyTranslations($, dict, missing, lang);
  rewriteUrls($, lang, page.from, localizedPages);
  stripSeoLinks($);
  setLang($, lang);
  injectSeo($, canonicalUrl(page, lang), hreflangAlternates(page), xDefaultUrl(page));
  writeHtml(outFile(page, lang), $.html());
  return collectKeys($).length;
}

function writeBrowserCatalog() {
  const json = JSON.stringify(browserPayload());
  const body = `(function (root) {\n  "use strict";\n  root.__SACRAMENTO_I18N_CATALOG__ = ${json};\n})(typeof window !== "undefined" ? window : globalThis);\n`;
  fs.writeFileSync(path.join(ROOT, "Home/i18n-catalog.js"), body, "utf8");
}

function main() {
  const translations = loadTranslations();
  const missing = [];
  const localizedPages = prerenderPages();
  rmGenerated();
  writeBrowserCatalog();
  fs.writeFileSync(path.join(ROOT, "sitemap.xml"), sitemapXml(), "utf8");
  fs.writeFileSync(path.join(ROOT, "_redirects"), netlifyRedirectsFile() + "\n", "utf8");

  for (const lang of LANGS) {
    const dict = translations[lang] || {};
    for (const page of localizedPages) {
      prerenderPage({ page, lang, dict, missing, localizedPages });
    }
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
    console.error(`prerender-i18n: ${uniqueMissing.length} missing translation keys`);
    for (const row of uniqueMissing.slice(0, 80)) {
      console.error(`  [${row.lang}] ${row.attr} ${row.key}`);
    }
    process.exit(1);
  }
  console.log(
    `prerender-i18n: wrote en/, es/, pt/ for ${localizedPages.map((p) => p.id).join(", ")}`
  );
}

main();
