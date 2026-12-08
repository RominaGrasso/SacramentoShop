/**
 * GA4 Consent Mode bootstrap and Meta Pixel gate.
 * Consent Mode does not control Meta Pixel; ads events load only after accepted cookies.
 *
 * Denied → granted on the same document: consent update + Meta Pixel only.
 * Do not send a second gtag page_view / config; the first config already
 * recorded the view (cookieless if consent was still denied).
 */
(function () {
  "use strict";

  var GA_ID = "G-72TT5VCG5S";
  var PIXEL_SRC = "/Home/meta-pixel.js?v=20261208consent";
  var STORAGE_KEY = "sacramentoCookieConsent";
  var GRANTED = {
    analytics_storage: "granted",
    ad_storage: "granted",
    ad_user_data: "granted",
    ad_personalization: "granted"
  };
  var DENIED = {
    analytics_storage: "denied",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied"
  };

  function isLanguageGatewayPath() {
    var path = String(location.pathname || "/").replace(/\/+$/, "") || "/";
    return path === "/" || path === "/index.html";
  }

  function hasAutomaticLanguageRedirect() {
    if (!isLanguageGatewayPath()) return false;
    try {
      if (localStorage.getItem("sacramentoLanguageChosen") !== "1") return false;
      var lang = localStorage.getItem("selectedLanguage");
      return lang === "en" || lang === "es" || lang === "pt";
    } catch (_) {
      return false;
    }
  }

  if (hasAutomaticLanguageRedirect()) {
    return;
  }

  if (window.__SACRAMENTO_TRACKING_CONSENT_BOOTED__) {
    return;
  }
  window.__SACRAMENTO_TRACKING_CONSENT_BOOTED__ = true;

  function getPreference() {
    try {
      var value = localStorage.getItem(STORAGE_KEY);
      if (value === "accepted" || value === "rejected") return value;
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  window.gtag = window.gtag || gtag;

  gtag("consent", "default", Object.assign({ wait_for_update: 500 }, DENIED));

  var preference = getPreference();
  if (preference === "accepted") {
    gtag("consent", "update", GRANTED);
  } else if (preference === "rejected") {
    gtag("consent", "update", DENIED);
  }

  var loader = document.createElement("script");
  loader.async = true;
  loader.src = "https://www.googletagmanager.com/gtag/js?id=" + GA_ID;
  document.head.appendChild(loader);
  if (!window.__SACRAMENTO_GA_CONFIGURED__) {
    window.__SACRAMENTO_GA_CONFIGURED__ = true;
    gtag("js", new Date());
    gtag("config", GA_ID);
  }

  function applyMetaPixelConsent(nextPreference) {
    var action = nextPreference === "accepted" ? "grant" : nextPreference === "rejected" ? "revoke" : "";
    if (!action) return;
    var previous = window.__SACRAMENTO_FB_CONSENT__;
    window.__SACRAMENTO_FB_CONSENT__ = action;
    if (typeof window.fbq !== "function") return;
    window.fbq("consent", action);
    if (action === "grant" && previous === "revoke") {
      window.fbq("track", "PageView");
    }
  }

  function loadMetaPixel() {
    if (window.__SACRAMENTO_META_PIXEL_LOADED__) {
      applyMetaPixelConsent("accepted");
      return;
    }
    window.__SACRAMENTO_FB_CONSENT__ = "grant";
    window.__SACRAMENTO_META_PIXEL_LOADED__ = true;
    if (document.querySelector('script[src*="meta-pixel.js"]')) {
      applyMetaPixelConsent("accepted");
      return;
    }
    var script = document.createElement("script");
    script.src = PIXEL_SRC;
    document.head.appendChild(script);
  }

  window.sacramentoApplyStoredTrackingConsent = function (nextPreference) {
    if (typeof window.gtag === "function") {
      if (nextPreference === "accepted") {
        window.gtag("consent", "update", GRANTED);
      } else if (nextPreference === "rejected") {
        window.gtag("consent", "update", DENIED);
      }
    }
    if (nextPreference === "accepted") {
      loadMetaPixel();
    } else if (nextPreference === "rejected") {
      applyMetaPixelConsent("rejected");
    }
  };

  if (preference === "accepted") loadMetaPixel();
})();
