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
  experience("walkingtour")
];

/** Held back from localization until a content/commercial decision. */
export const deferredPages = [
  {
    id: "bar",
    file: "Actividades/bar.html",
    title: "Bar Hopping Experience",
    onHome: false,
    sitemap: true
  },
  {
    id: "coffee1",
    file: "Actividades/coffee1.html",
    title: "Coffee Experience | Sacramento Adventures",
    onHome: false,
    sitemap: true
  },
  {
    id: "corporate-boat",
    file: "Actividades/corporate-boat.html",
    title: "Corporate Sunset Boat Experience",
    onHome: false,
    sitemap: true
  },
  {
    id: "toros-night",
    file: "Actividades/toros-night.html",
    title: "(missing <title>)",
    onHome: false,
    sitemap: true
  },
  {
    id: "romantic",
    file: "Actividades/romantic.html",
    title: "Romantic Dinner Premium | Sacramento Experiences",
    onHome: true,
    sitemap: true
  }
];

export const legacySitemap = [
  "/Home/agencies.html",
  "/Home/cancellation.html",
  "/Home/privacy.html",
  "/Home/terms.html",
  "/paquetes/index.html",
  "/Actividades/aboutus.html",
  "/Actividades/aftertour.html",
  "/Actividades/asado-boat.html",
  "/Actividades/asado-experience-montevideo.html",
  "/Actividades/bar.html",
  "/Actividades/barbot-brewpub.html",
  "/Actividades/barbot.html",
  "/Actividades/bodega-boutique.html",
  "/Actividades/bruma.html",
  "/Actividades/candombe.html",
  "/Actividades/chivito.html",
  "/Actividades/coffee1.html",
  "/Actividades/colonia-wellness.html",
  "/Actividades/corporate-boat.html",
  "/Actividades/day.html",
  "/Actividades/experiencia-bodega.html",
  "/Actividades/food1.html",
  "/Actividades/fullday-colonia.html",
  "/Actividades/fullday-punta.html",
  "/Actividades/golden-mile.html",
  "/Actividades/golfcart.html",
  "/Actividades/historic-lasliebres.html",
  "/Actividades/hotel-royal.html",
  "/Actividades/hotel-sheraton.html",
  "/Actividades/la-josefina.html",
  "/Actividades/lasliebres-dining.html",
  "/Actividades/lasliebres.html",
  "/Actividades/legado.html",
  "/Actividades/mision-night.html",
  "/Actividades/montevideo-city-tour.html",
  "/Actividades/montevideo-ciudad-vieja.html",
  "/Actividades/night-walkingtour.html",
  "/Actividades/night.html",
  "/Actividades/plaza1.html",
  "/Actividades/private-walkingtour.html",
  "/Actividades/quinton.html",
  "/Actividades/romantic.html",
  "/Actividades/s34-gin.html",
  "/Actividades/sio-night.html",
  "/Actividades/sio.html",
  "/Actividades/sunset-boat.html",
  "/Actividades/toros-night.html",
  "/Actividades/traslado-plaza-letras.html",
  "/Actividades/vinos.html",
  "/Actividades/walking-asado.html",
  "/Actividades/walking-charco.html"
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

export function redirectRules() {
  const rules = [];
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
