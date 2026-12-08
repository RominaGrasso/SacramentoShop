/**
 * Site-wide language bootstrap: persisted preference after explicit choice (popup or header).
 * Load before language-prompt.js and index.js on pages that use translations.
 */
(function (global) {
  "use strict";

  const STORAGE_KEY = "selectedLanguage";
  const CHOSEN_KEY = "sacramentoLanguageChosen";
  const VIEW_KEY = "sacramentoViewLang";
  const VIEW_QUERY = "sacramento_lang";
  const VALID = new Set(["en", "es", "pt"]);
  const SITE_PREFIXES = [
    ["Assets/", "/Assets/"],
    ["Home/", "/Home/"],
    ["Styles/", "/Styles/"],
    ["Actividades/", "/Actividades/"],
    ["paquetes/", "/paquetes/"],
    ["data/", "/Home/data/"]
  ];

  function resolveSiteUrl(raw) {
    if (!raw) return raw;
    const trimmed = String(raw).trim();
    if (
      !trimmed ||
      /^(https?:|\/\/|data:|mailto:|tel:|javascript:|#)/i.test(trimmed)
    ) {
      return trimmed;
    }
    if (trimmed.startsWith("/")) return trimmed;

    const hashIdx = trimmed.indexOf("#");
    const hash = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
    const noHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const qIdx = noHash.indexOf("?");
    const query = qIdx >= 0 ? noHash.slice(qIdx) : "";
    let pathname = (qIdx >= 0 ? noHash.slice(0, qIdx) : noHash).replace(/\\/g, "/");

    while (pathname.startsWith("../")) pathname = pathname.slice(3);
    if (pathname.startsWith("./")) pathname = pathname.slice(2);

    for (const [prefix, abs] of SITE_PREFIXES) {
      if (pathname === prefix.slice(0, -1) || pathname.startsWith(prefix)) {
        return abs + pathname.slice(prefix.length) + query + hash;
      }
    }
    if (!pathname.includes("/") && /\.(js|css)$/i.test(pathname)) {
      return "/Home/" + pathname + query + hash;
    }
    return trimmed;
  }

  function markLanguageChosen() {
    try {
      localStorage.setItem(CHOSEN_KEY, "1");
    } catch (_) {
      /* ignore */
    }
  }

  function detectLanguageFromNavigator() {
    if (typeof navigator === "undefined") return "en";

    const tags = [];
    if (Array.isArray(navigator.languages)) tags.push(...navigator.languages);
    if (navigator.language) tags.push(navigator.language);

    for (const tag of tags) {
      const lower = String(tag || "").trim().toLowerCase();
      if (!lower) continue;
      if (lower.startsWith("es")) return "es";
      if (lower.startsWith("pt")) return "pt";
    }
    return "en";
  }

  function getStoredLanguage() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && VALID.has(stored)) return stored;
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  function hasUserChosenLanguage() {
    try {
      return localStorage.getItem(CHOSEN_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function validLang(value) {
    const lang = String(value || "")
      .trim()
      .toLowerCase();
    return VALID.has(lang) ? lang : null;
  }

  function normalizePathname(pathname) {
    return String(pathname || "").replace(/\\/g, "/");
  }

  function pathnameKey(pathname) {
    return normalizePathname(pathname).replace(/\/+$/, "") || "/";
  }

  function getLocaleFromPath(pathname) {
    const raw =
      pathname ||
      (typeof window !== "undefined" && window.location && window.location.pathname) ||
      "";
    const match = String(raw).match(/^\/(en|es|pt)(?=\/|$)/i);
    return match ? match[1].toLowerCase() : null;
  }

  function i18nCatalog() {
    return global.__SACRAMENTO_I18N_CATALOG__ || null;
  }

  /** When the catalog script is not in the head yet, still recover legacy activity files. */
  const NON_LOCALIZED_ACTIVITY_SLUGS = new Set([
    "aboutus",
    "aftertour",
    "bar",
    "day",
    "night",
    "hotel-royal",
    "hotel-sheraton",
    "hotel-radisson",
    "mision-night"
  ]);

  function experienceAliasFromPath(pathname) {
    const key = pathnameKey(pathname);
    const match = key.match(/^\/actividades\/([^/]+?)(?:\.html)?$/i);
    if (!match) return null;
    const slug = String(match[1] || "").toLowerCase();
    if (!slug || NON_LOCALIZED_ACTIVITY_SLUGS.has(slug)) return null;
    return { kind: "experience", id: slug, localePath: "/actividades/" + slug + "/" };
  }

  function catalogPageByAlias(pathname) {
    if (getLocaleFromPath(pathname)) return null;
    const catalog = i18nCatalog();
    if (!catalog || !Array.isArray(catalog.pages)) return null;
    const key = pathnameKey(pathname).toLowerCase();
    for (const page of catalog.pages) {
      if (!page.prerender) continue;
      for (const alias of page.aliases || []) {
        const aliasKey = pathnameKey(alias).toLowerCase();
        if (aliasKey === key) return page;
      }
    }
    return null;
  }

  function localizedPathForCatalogPage(page, lang) {
    const safe = VALID.has(lang) ? lang : "en";
    if (!page) return "/" + safe + "/";
    if (page.kind === "home") return "/" + safe + "/";
    const localePath = page.localePath || "/";
    return "/" + safe + (localePath.endsWith("/") ? localePath : localePath + "/");
  }

  /**
   * Home aliases after Pretty URLs or relative links (not /home/payment-*).
   * Localized /en|/es|/pt paths are never aliases.
   */
  function isHomeAlias(pathname) {
    const page = catalogPageByAlias(pathname);
    if (page) return page.id === "home";
    if (getLocaleFromPath(pathname)) return false;
    const key = pathnameKey(pathname).toLowerCase();
    return key === "/home" || key === "/home/index" || key === "/home/index.html";
  }

  /**
   * Cabalgata aliases (legacy file + Pretty URL). Localized /{lang}/actividades/cabal/ is not an alias.
   */
  function isCabalAlias(pathname) {
    const page = catalogPageByAlias(pathname);
    if (page) return page.id === "cabal";
    if (getLocaleFromPath(pathname)) return false;
    const key = pathnameKey(pathname).toLowerCase();
    return key === "/actividades/cabal" || key === "/actividades/cabal.html";
  }

  function activeViewLang() {
    return getLocaleFromPath() || getViewLanguage() || getStoredLanguage();
  }

  function isLanguageGatewayPath(pathname) {
    const raw =
      pathname ||
      (typeof window !== "undefined" && window.location && window.location.pathname) ||
      "";
    const p = String(raw).replace(/\/+$/, "") || "/";
    return p === "/" || p === "/index.html";
  }

  function getViewLanguage() {
    try {
      const view = sessionStorage.getItem(VIEW_KEY);
      if (view && VALID.has(view)) return view;
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  function setViewLanguage(lang) {
    if (!VALID.has(lang)) return;
    try {
      sessionStorage.setItem(VIEW_KEY, lang);
    } catch (_) {
      /* ignore */
    }
  }

  function clearLegacyViewLanguage() {
    try {
      localStorage.removeItem(VIEW_KEY);
    } catch (_) {
      /* ignore */
    }
  }

  function persistLanguageChoice(lang) {
    const safe = VALID.has(lang) ? lang : "en";
    try {
      localStorage.setItem(STORAGE_KEY, safe);
      localStorage.setItem(CHOSEN_KEY, "1");
    } catch (_) {
      /* ignore */
    }
    markLanguageChosen();
    setViewLanguage(safe);
    return safe;
  }

  function getDisplayLanguage() {
    const fromPath = getLocaleFromPath();
    if (fromPath) return fromPath;
    const view = getViewLanguage();
    if (view) return view;
    const stored = getStoredLanguage();
    if (stored) return stored;
    return detectLanguageFromNavigator();
  }

  function getInitialLanguage() {
    return getDisplayLanguage();
  }

  function withQueryAndHash(path) {
    if (typeof window === "undefined" || !window.location) return path;
    return path + (window.location.search || "") + (window.location.hash || "");
  }

  function localizedPathForLang(lang, pathname) {
    const safe = VALID.has(lang) ? lang : "en";
    const raw =
      pathname ||
      (typeof window !== "undefined" && window.location && window.location.pathname) ||
      "/";
    if (getLocaleFromPath(raw)) {
      return raw.replace(/^\/(en|es|pt)(?=\/|$)/i, "/" + safe);
    }
    return "/" + safe + "/";
  }

  function navigateToLocalizedLang(lang, options) {
    const safe = persistLanguageChoice(lang);
    if (typeof window === "undefined" || !window.location) return safe;
    const nextPath = localizedPathForLang(safe);
    const next = withQueryAndHash(
      nextPath.endsWith("/") || nextPath.split("/").pop().includes(".")
        ? nextPath
        : nextPath + "/"
    );
    const current =
      window.location.pathname + (window.location.search || "") + (window.location.hash || "");
    if (options && options.replace) {
      window.location.replace(next);
    } else if (next !== current) {
      window.location.assign(next);
    }
    return safe;
  }

  function hrefOf(url) {
    return url.pathname + url.search + url.hash;
  }

  function replaceLocation(url) {
    const next = hrefOf(url);
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, "", next);
    }
  }

  function ensureOriginBaseHref() {
    if (typeof document === "undefined") return;
    if (document.querySelector("base")) return;
    const head = document.head || document.getElementsByTagName("head")[0];
    if (!head) return;
    const base = document.createElement("base");
    base.setAttribute("href", "/");
    head.insertBefore(base, head.firstChild);
  }

  function applyDocumentLang(lang) {
    if (!validLang(lang) || typeof document === "undefined") return;
    document.documentElement.lang = lang;
    document.documentElement.classList.add("sacramento-lang-ready");
    global.__SACRAMENTO_ACTIVE_LANG__ = lang;
  }

  /**
   * Explicit vs legacy:
   * - Path /en|/es|/pt is an explicit localized URL. It always wins.
   *   sacramento_lang is stripped and never changes that locale (residual query).
   * - Home/Cabalgata aliases are legacy entry points. A valid sacramento_lang is
   *   recovered, then we replace to the localized path and drop the param.
   * Netlify 301 /home → /en/?sacramento_lang=es is indistinguishable from an
   * explicit visit to /en/?sacramento_lang=es, so we do not recover on localized
   * paths. In-site links are rewritten to /{lang}/ so that 301 is not used.
   */
  function recoverLegacyLanguage() {
    if (typeof window === "undefined" || !window.location) return;
    try {
      const url = new URL(window.location.href);
      const queryLang = validLang(url.searchParams.get(VIEW_QUERY));
      const hadQuery = url.searchParams.has(VIEW_QUERY);
      if (hadQuery) url.searchParams.delete(VIEW_QUERY);

      const pathLocale = getLocaleFromPath(url.pathname);
      if (pathLocale) {
        setViewLanguage(pathLocale);
        applyDocumentLang(pathLocale);
        if (hadQuery) replaceLocation(url);
        return;
      }

      if (isLanguageGatewayPath(url.pathname)) {
        if (queryLang) setViewLanguage(queryLang);
        if (hadQuery) replaceLocation(url);
        return;
      }

      const aliasPage =
        catalogPageByAlias(url.pathname) ||
        experienceAliasFromPath(url.pathname);
      if (aliasPage || isHomeAlias(url.pathname) || isCabalAlias(url.pathname)) {
        // Do not infer locale from the browser: that hid the first-visit prompt on
        // Home aliases by sending people to /{lang}/ before they chose a language.
        const lang =
          queryLang ||
          (hasUserChosenLanguage() ? getViewLanguage() || getStoredLanguage() : null) ||
          getStoredLanguage();
        if (!lang) {
          return;
        }
        setViewLanguage(lang);
        const page =
          aliasPage ||
          (isHomeAlias(url.pathname)
            ? { kind: "home" }
            : { kind: "experience", localePath: "/actividades/cabal/" });
        url.pathname = localizedPathForCatalogPage(page, lang);
        const next = hrefOf(url);
        const current = hrefOf(new URL(window.location.href));
        if (next === current || global.__SACRAMENTO_LEGACY_LANG_REDIRECT__) {
          applyDocumentLang(lang);
          return;
        }
        global.__SACRAMENTO_LEGACY_LANG_REDIRECT__ = true;
        applyDocumentLang(lang);
        // Keep the current document: location.replace in <head> aborted
        // DOMContentLoaded. After replaceState the pretty path would break
        // remaining relative ../Home scripts, so pin <base href="/"> first.
        if (page.kind !== "home") ensureOriginBaseHref();
        replaceLocation(url);
        return;
      }

      if (queryLang) setViewLanguage(queryLang);
      if (hadQuery) replaceLocation(url);
      const view = getViewLanguage();
      if (view) applyDocumentLang(view);
    } catch (_) {
      /* ignore */
    }
  }

  function decorateUrlWithViewLang(url, lang) {
    if (!url || !lang || !VALID.has(lang)) return url;
    if (getLocaleFromPath(url.pathname) || isLanguageGatewayPath(url.pathname)) return url;
    if (catalogPageByAlias(url.pathname) || isHomeAlias(url.pathname) || isCabalAlias(url.pathname)) {
      return url;
    }
    const path = normalizePathname(url.pathname);
    if (!path || path === "/") return url;
    url.searchParams.set(VIEW_QUERY, lang);
    return url;
  }

  function applyLangToInternalUrl(url, lang) {
    if (!url || !validLang(lang)) return url;
    const page = catalogPageByAlias(url.pathname);
    if (page) {
      url.pathname = localizedPathForCatalogPage(page, lang);
      url.searchParams.delete(VIEW_QUERY);
      return url;
    }
    if (isHomeAlias(url.pathname)) {
      url.pathname = "/" + lang + "/";
      url.searchParams.delete(VIEW_QUERY);
      return url;
    }
    if (isCabalAlias(url.pathname)) {
      url.pathname = "/" + lang + "/actividades/cabal/";
      url.searchParams.delete(VIEW_QUERY);
      return url;
    }
    return decorateUrlWithViewLang(url, lang);
  }

  function rewriteLocaleAwareInternalLinks(root) {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const lang = activeViewLang();
    if (!lang || !VALID.has(lang)) return;
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll("a[href]").forEach((anchor) => {
      const href = anchor.getAttribute("href");
      if (
        !href ||
        href.startsWith("#") ||
        href.startsWith("javascript:") ||
        href.startsWith("mailto:") ||
        href.startsWith("tel:")
      ) {
        return;
      }
      let url;
      try {
        url = new URL(href, window.location.href);
      } catch (_) {
        return;
      }
      if (url.origin !== window.location.origin) return;
      applyLangToInternalUrl(url, lang);
      anchor.setAttribute("href", hrefOf(url));
    });
  }

  function wrapWindowOpen() {
    if (typeof window === "undefined" || typeof window.open !== "function") return;
    if (window.__SACRAMENTO_OPEN_WRAPPED__) return;
    window.__SACRAMENTO_OPEN_WRAPPED__ = true;
    const original = window.open.bind(window);
    window.open = function (url, target, features) {
      const lang = activeViewLang();
      if (url && lang && typeof url === "string") {
        try {
          const resolved = new URL(url, window.location.href);
          if (resolved.origin === window.location.origin) {
            applyLangToInternalUrl(resolved, lang);
            url = hrefOf(resolved);
          }
        } catch (_) {
          /* keep original url */
        }
      }
      return original(url, target, features);
    };
  }

  global.detectLanguageFromNavigator = detectLanguageFromNavigator;
  global.getStoredLanguage = getStoredLanguage;
  global.hasUserChosenLanguage = hasUserChosenLanguage;
  global.sacramentoHasUserChosenLanguage = hasUserChosenLanguage;
  global.sacramentoMarkLanguageChosen = markLanguageChosen;
  global.getInitialLanguage = getInitialLanguage;
  global.sacramentoGetInitialLanguage = getInitialLanguage;
  global.sacramentoGetLocaleFromPath = getLocaleFromPath;
  global.sacramentoIsLanguageGatewayPath = isLanguageGatewayPath;
  global.sacramentoGetViewLanguage = getViewLanguage;
  global.sacramentoSetViewLanguage = setViewLanguage;
  global.sacramentoPersistLanguageChoice = persistLanguageChoice;
  global.sacramentoGetDisplayLanguage = getDisplayLanguage;
  global.sacramentoLocalizedPathForLang = localizedPathForLang;
  global.sacramentoNavigateToLocalizedLang = navigateToLocalizedLang;
  global.sacramentoRewriteLocaleAwareInternalLinks = rewriteLocaleAwareInternalLinks;
  global.sacramentoResolveSiteUrl = resolveSiteUrl;
  global.sacramentoIsHomeAlias = isHomeAlias;
  global.sacramentoIsCabalAlias = isCabalAlias;
  global.sacramentoValidLang = validLang;
  global.__SACRAMENTO_ASSETS_BASE__ = "/Assets/";
  global.__SACRAMENTO_HOME_BASE__ = "/Home/";

  clearLegacyViewLanguage();
  recoverLegacyLanguage();

  if (typeof document !== "undefined" && isLanguageGatewayPath() && !hasUserChosenLanguage()) {
    document.documentElement.classList.add("sacramento-awaiting-lang");
  }

  wrapWindowOpen();

  if (typeof document !== "undefined") {
    const runRewrite = () => rewriteLocaleAwareInternalLinks(document);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", runRewrite, { once: true });
    } else {
      runRewrite();
    }
    document.addEventListener("sacramento:footerMounted", runRewrite);
  }
})(typeof window !== "undefined" ? window : globalThis);
