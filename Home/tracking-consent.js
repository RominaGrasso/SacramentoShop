/**
 * GA4 Consent Mode bootstrap and Meta Pixel gate for Home + Cabalgata.
 * Consent Mode does not control Meta Pixel; ads events load only after accepted cookies.
 */
(function () {
  "use strict";

  var GA_ID = "G-72TT5VCG5S";
  var PIXEL_SRC = "/Home/meta-pixel.js?v=20260715";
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
  gtag("js", new Date());
  gtag("config", GA_ID);

  function loadMetaPixel() {
    if (window.__SACRAMENTO_META_PIXEL_LOADED__) return;
    if (document.querySelector('script[src*="meta-pixel.js"]')) {
      window.__SACRAMENTO_META_PIXEL_LOADED__ = true;
      return;
    }
    window.__SACRAMENTO_META_PIXEL_LOADED__ = true;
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
    if (nextPreference === "accepted") loadMetaPixel();
  };

  if (preference === "accepted") loadMetaPixel();
})();
