/** Single source of truth for locale URLs, aliases, canonicals, hreflang, sitemap, redirects. */

export const ORIGIN = "https://sacraadventures.com";
export const LANGS = ["en", "es", "pt"];

function experience(id) {
  return {
    id,
    kind: "experience",
    prerender: true,
    sitemap: true,
    source: `Actividades/${id}.html`,
    from: "actividad",
    localePath: `/actividades/${id}/`,
    xDefault: "en",
    aliases: [
      `/Actividades/${id}.html`,
      `/actividades/${id}.html`,
      `/Actividades/${id}`,
      `/actividades/${id}`
    ]
  };
}

export const pages = [
  {
    id: "gateway",
    kind: "gateway",
    prerender: false,
    sitemap: true,
    path: "/"
  },
  {
    id: "home",
    kind: "home",
    prerender: true,
    sitemap: true,
    source: "Home/index.html",
    from: "home",
    localePath: "/",
    xDefault: "gateway",
    aliases: ["/Home/index.html", "/home", "/home/", "/Home/index"]
  },
  experience("cabal"),
  experience("kayak"),
  experience("mate"),
  experience("bike"),
  experience("walkingtour"),
  ...[
    "asado-boat",
    "asado-experience-montevideo",
    "barbot",
    "barbot-brewpub",
    "bodega-boutique",
    "bruma",
    "candombe",
    "chivito",
    "colonia-wellness",
    "experiencia-bodega",
    "food1",
    "fullday-colonia",
    "fullday-punta",
    "golden-mile",
    "golfcart",
    "historic-lasliebres",
    "lasliebres",
    "lasliebres-dining",
    "legado",
    "montevideo-ciudad-vieja",
    "montevideo-city-tour",
    "night-walkingtour",
    "plaza1",
    "private-walkingtour",
    "quinton",
    "romantic",
    "s34-gin",
    "sio",
    "sunset-boat",
    "traslado-plaza-letras",
    "vinos",
    "walking-asado",
    "walking-charco"
  ].map(experience)
];

/** Held back from localization until a content/commercial decision. */
export const deferredPages = [
  {
    id: "bar",
    file: "Actividades/bar.html",
    title: "Bar Hopping Experience",
    onHome: false,
    sitemap: true
  }
];

/** Retired commercially. Not prerendered, not in sitemap. Netlify 410. */
export const withdrawnExperiences = [
  { id: "la-josefina" },
  { id: "coffee1" },
  { id: "corporate-boat" },
  { id: "toros-night" },
  { id: "sio-night" }
];

export const legacySitemap = [
  "/Home/agencies.html",
  "/Home/cancellation.html",
  "/Home/privacy.html",
  "/Home/terms.html",
  "/paquetes/index.html",
  "/Actividades/aboutus.html",
  "/Actividades/aftertour.html",
  "/Actividades/bar.html",
  "/Actividades/day.html",
  "/Actividades/hotel-royal.html",
  "/Actividades/hotel-sheraton.html",
  "/Actividades/hotel-radisson.html",
  "/Actividades/mision-night.html",
  "/Actividades/night.html"
];

function pathnameKey(pathname) {
  return String(pathname || "").replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

export function prerenderPages() {
  return pages.filter((page) => page.prerender);
}

export function localizedPath(page, lang) {
  if (!page) return "/";
  if (page.kind === "gateway") return "/";
  if (page.kind === "home") return `/${lang}/`;
  return `/${lang}${page.localePath}`;
}

export function canonicalUrl(page, lang) {
  return `${ORIGIN}${localizedPath(page, lang)}`;
}

export function xDefaultUrl(page) {
  if (!page || page.kind === "gateway" || page.xDefault === "gateway") {
    return `${ORIGIN}/`;
  }
  return canonicalUrl(page, "en");
}

export function hreflangAlternates(page) {
  if (page.kind === "gateway") {
    return LANGS.map((lang) => [lang, `${ORIGIN}/${lang}/`]);
  }
  return LANGS.map((lang) => [lang, canonicalUrl(page, lang)]);
}

export function findPageByAlias(pathname) {
  const key = pathnameKey(pathname).toLowerCase();
  for (const page of prerenderPages()) {
    for (const alias of page.aliases || []) {
      if (pathnameKey(alias).toLowerCase() === key) return page;
    }
  }
  return null;
}

export function browserPayload() {
  return {
    ORIGIN,
    LANGS,
    pages: pages.map((page) => ({
      id: page.id,
      kind: page.kind,
      prerender: Boolean(page.prerender),
      localePath: page.localePath || page.path || "/",
      aliases: page.aliases || [],
      xDefault: page.xDefault || null
    }))
  };
}

export function sitemapLocs() {
  const locs = [];
  for (const page of pages) {
    if (!page.sitemap) continue;
    if (page.kind === "gateway") {
      locs.push(`${ORIGIN}/`);
      continue;
    }
    if (page.prerender) {
      for (const lang of LANGS) locs.push(canonicalUrl(page, lang));
    }
  }
  for (const path of legacySitemap) {
    locs.push(`${ORIGIN}${path}`);
  }
  return locs;
}

export function withdrawnPathnames() {
  const paths = new Set();
  for (const { id } of withdrawnExperiences) {
    const ids = [...new Set([id, id.toLowerCase(), id.toUpperCase()])];
    for (const slug of ids) {
      for (const folder of ["Actividades", "actividades"]) {
        paths.add(`/${folder}/${slug}.html`);
        paths.add(`/${folder}/${slug}`);
        paths.add(`/${folder}/${slug}/`);
      }
      for (const lang of LANGS) {
        for (const folder of ["actividades", "Actividades"]) {
          paths.add(`/${lang}/${folder}/${slug}/`);
          paths.add(`/${lang}/${folder}/${slug}`);
          paths.add(`/${lang}/${folder}/${slug}.html`);
        }
      }
    }
  }
  return [...paths];
}

export function redirectRules() {
  const rules = [];
  for (const from of withdrawnPathnames()) {
    rules.push({ from, to: "/gone.html", status: 410, force: true });
  }
  for (const page of prerenderPages()) {
    const dest = localizedPath(page, "en");
    for (const alias of page.aliases || []) {
      rules.push({ from: alias, to: dest, status: 301, force: true });
    }
  }
  return rules;
}

export function netlifyRedirectsFile() {
  return redirectRules()
    .map((rule) => `${rule.from}  ${rule.to}  ${rule.status}!`)
    .join("\n");
}

export function sitemapXml() {
  const urls = sitemapLocs()
    .map((loc) => `  <url>\n    <loc>${loc}</loc>\n  </url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
