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

  function getLocaleFromPath(pathname) {
    const raw =
      pathname ||
      (typeof window !== "undefined" && window.location && window.location.pathname) ||
      "";
    const match = String(raw).match(/^\/(en|es|pt)(?=\/|$)/i);
    return match ? match[1].toLowerCase() : null;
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

  function consumeViewLangQuery() {
    if (typeof window === "undefined" || !window.location) return;
    try {
      const url = new URL(window.location.href);
      const fromQuery = url.searchParams.get(VIEW_QUERY);
      if (fromQuery && VALID.has(fromQuery.toLowerCase())) {
        setViewLanguage(fromQuery.toLowerCase());
      }
      if (url.searchParams.has(VIEW_QUERY)) {
        url.searchParams.delete(VIEW_QUERY);
        const next = url.pathname + url.search + url.hash;
        if (window.history && window.history.replaceState) {
          window.history.replaceState(null, "", next);
        }
      }
    } catch (_) {
      /* ignore */
    }
  }

  function decorateUrlWithViewLang(url, lang) {
    if (!url || !lang || !VALID.has(lang)) return url;
    if (getLocaleFromPath(url.pathname) || isLanguageGatewayPath(url.pathname)) return url;
    const path = url.pathname.replace(/\\/g, "/");
    if (!path || path === "/") return url;
    url.searchParams.set(VIEW_QUERY, lang);
    return url;
  }

  function rewriteLocaleAwareInternalLinks(root) {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const lang = getLocaleFromPath() || getViewLanguage();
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
      const pathname = url.pathname.replace(/\\/g, "/");
      if (/\/Home\/index\.html$/i.test(pathname)) {
        url.pathname = "/" + lang + "/";
      } else if (/\/Actividades\/cabal\.html$/i.test(pathname)) {
        url.pathname = "/" + lang + "/actividades/cabal/";
      } else {
        decorateUrlWithViewLang(url, lang);
      }
      anchor.setAttribute("href", url.pathname + url.search + url.hash);
    });
  }

  function wrapWindowOpen() {
    if (typeof window === "undefined" || typeof window.open !== "function") return;
    if (window.__SACRAMENTO_OPEN_WRAPPED__) return;
    window.__SACRAMENTO_OPEN_WRAPPED__ = true;
    const original = window.open.bind(window);
    window.open = function (url, target, features) {
      const lang = getLocaleFromPath() || getViewLanguage();
      if (url && lang && typeof url === "string") {
        try {
          const resolved = new URL(url, window.location.href);
          if (resolved.origin === window.location.origin) {
            if (/\/Home\/index\.html$/i.test(resolved.pathname)) {
              resolved.pathname = "/" + lang + "/";
            } else if (/\/Actividades\/cabal\.html$/i.test(resolved.pathname)) {
              resolved.pathname = "/" + lang + "/actividades/cabal/";
            } else {
              decorateUrlWithViewLang(resolved, lang);
            }
            url = resolved.pathname + resolved.search + resolved.hash;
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
  global.__SACRAMENTO_ASSETS_BASE__ = "/Assets/";
  global.__SACRAMENTO_HOME_BASE__ = "/Home/";

  clearLegacyViewLanguage();
  consumeViewLangQuery();

  const pathLocale = getLocaleFromPath();
  if (pathLocale) {
    setViewLanguage(pathLocale);
    if (typeof document !== "undefined") {
      document.documentElement.lang = pathLocale;
      document.documentElement.classList.add("sacramento-lang-ready");
    }
    global.__SACRAMENTO_ACTIVE_LANG__ = pathLocale;
  } else if (typeof document !== "undefined" && !hasUserChosenLanguage()) {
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
