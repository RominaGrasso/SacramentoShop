/**
 * Buquebus day-tour packages: instruction modal and consented GA4 outbound events.
 * Booking, prices and payment stay on Buquebus. No Sacramento checkout.
 */
(function (global) {
  "use strict";

  var BUQUEBUS_URL = "https://www.buquebus.com/int";
  var STORAGE_KEY = "sacramentoCookieConsent";
  var PACKAGES = {
    magica: {
      id: "magica",
      event: "buquebus_colonia_magica_click",
      name: "Colonia Mágica | Merienda + Tour Nocturno por Barrio Histórico"
    },
    tradicional: {
      id: "tradicional",
      event: "buquebus_colonia_tradicional_click",
      name: "Colonia Tradicional | Taller Candombe + Vinoteca"
    }
  };

  var dialog = null;
  var lastFocus = null;
  var activePackage = null;
  var lastOutboundKey = "";

  function t(key, fallback) {
    var lang =
      (typeof global.sacramentoGetDisplayLanguage === "function" &&
        global.sacramentoGetDisplayLanguage()) ||
      (typeof global.getInitialLanguage === "function" && global.getInitialLanguage()) ||
      "en";
    var dict = (global.__SACRAMENTO_TRANSLATIONS || {})[lang] || {};
    if (dict[key]) return dict[key];
    var en = (global.__SACRAMENTO_TRANSLATIONS || {}).en || {};
    return en[key] || fallback || key;
  }

  function cookiePreference() {
    try {
      var value = localStorage.getItem(STORAGE_KEY);
      if (value === "accepted" || value === "rejected") return value;
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  function currentLang() {
    if (typeof global.sacramentoGetDisplayLanguage === "function") {
      return global.sacramentoGetDisplayLanguage() || "en";
    }
    if (typeof global.getInitialLanguage === "function") {
      return global.getInitialLanguage() || "en";
    }
    return "en";
  }

  function applyTranslations(root) {
    var scope = root || document;
    var dict =
      (global.__SACRAMENTO_TRANSLATIONS || {})[currentLang()] ||
      (global.__SACRAMENTO_TRANSLATIONS || {}).en ||
      {};
    scope.querySelectorAll("[data-translate]").forEach(function (el) {
      var key = el.getAttribute("data-translate");
      if (key && Object.prototype.hasOwnProperty.call(dict, key)) {
        el.textContent = dict[key];
      }
    });
    scope.querySelectorAll("[data-translate-aria-label]").forEach(function (el) {
      var key = el.getAttribute("data-translate-aria-label");
      if (key && dict[key]) el.setAttribute("aria-label", dict[key]);
    });
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("div");
    dialog.id = "buquebusBookingModal";
    dialog.className = "buquebus-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "buquebusModalTitle");
    dialog.setAttribute("aria-hidden", "true");
    dialog.hidden = true;
    dialog.innerHTML =
      '<div class="buquebus-modal__backdrop" data-buquebus-close="1" tabindex="-1"></div>' +
      '<div class="buquebus-modal__panel" role="document">' +
      '<button type="button" class="home-category-modal__close buquebus-modal__close" data-buquebus-close="1" data-translate-aria-label="buquebus_modal_close" aria-label="Close">' +
      '<i class="fa-solid fa-xmark" aria-hidden="true"></i></button>' +
      '<h2 class="buquebus-modal__title" id="buquebusModalTitle" data-translate="buquebus_modal_title">How to book your getaway?</h2>' +
      '<p class="buquebus-modal__package" id="buquebusModalPackage"></p>' +
      '<ol class="buquebus-modal__steps">' +
      '<li data-translate="buquebus_modal_step_1">Go to the official Buquebus website.</li>' +
      '<li data-translate="buquebus_modal_step_2">Select the «Day Tours» option.</li>' +
      '<li data-translate="buquebus_modal_step_3">Choose your travel date, Thursday to Sunday.</li>' +
      '<li id="buquebusModalStep4"></li>' +
      '<li data-translate="buquebus_modal_step_5">Complete your booking directly on Buquebus.</li>' +
      "</ol>" +
      '<p class="buquebus-modal__note" data-translate="buquebus_disclaimer">' +
      "Fares, availability, booking and payment are managed directly by Buquebus." +
      "</p>" +
      '<a class="btn buquebus-modal__continue" id="buquebusModalContinue" href="https://www.buquebus.com/int" rel="noopener noreferrer" target="_blank" data-translate="buquebus_modal_continue">Continue to Buquebus</a>' +
      "</div>";
    document.body.appendChild(dialog);
    dialog.addEventListener("click", function (event) {
      if (event.target && event.target.closest("[data-buquebus-close]")) {
        closeDialog();
      }
    });
    var continueLink = dialog.querySelector("#buquebusModalContinue");
    continueLink.addEventListener("click", function () {
      trackOutbound(activePackage);
    });
    return dialog;
  }

  function focusables() {
    if (!dialog) return [];
    return Array.prototype.slice.call(
      dialog.querySelectorAll(
        'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])'
      )
    ).filter(function (el) {
      return el.offsetParent !== null || el === document.activeElement;
    });
  }

  function onKeydown(event) {
    if (!dialog || dialog.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeDialog();
      return;
    }
    if (event.key !== "Tab") return;
    var nodes = focusables();
    if (!nodes.length) return;
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function fillDialog(pkg) {
    var nameEl = dialog.querySelector("#buquebusModalPackage");
    var step4 = dialog.querySelector("#buquebusModalStep4");
    var continueLink = dialog.querySelector("#buquebusModalContinue");
    nameEl.textContent = pkg.name;
    continueLink.setAttribute("href", BUQUEBUS_URL);
    continueLink.setAttribute("data-buquebus-package", pkg.id);
    applyTranslations(dialog);
    step4.textContent = t(
      "buquebus_modal_step_4",
      "Find the package «{name}»."
    ).replace("{name}", pkg.name);
  }

  function openDialog(packageId) {
    var pkg = PACKAGES[packageId];
    if (!pkg) return;
    ensureDialog();
    activePackage = pkg;
    lastFocus = document.activeElement;
    fillDialog(pkg);
    dialog.hidden = false;
    dialog.setAttribute("aria-hidden", "false");
    dialog.classList.add("buquebus-modal--open");
    document.body.classList.add("buquebus-modal-open");
    document.addEventListener("keydown", onKeydown);
    var closeBtn = dialog.querySelector(".buquebus-modal__close");
    window.setTimeout(function () {
      (closeBtn || dialog.querySelector("#buquebusModalContinue")).focus();
    }, 0);
  }

  function closeDialog() {
    if (!dialog || dialog.hidden) return;
    dialog.classList.remove("buquebus-modal--open");
    dialog.hidden = true;
    dialog.setAttribute("aria-hidden", "true");
    document.body.classList.remove("buquebus-modal-open");
    document.removeEventListener("keydown", onKeydown);
    activePackage = null;
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
    lastFocus = null;
  }

  function trackOutbound(pkg) {
    if (!pkg) return;
    if (cookiePreference() !== "accepted") return;
    var key = pkg.event + "|" + location.pathname;
    if (lastOutboundKey === key) return;
    lastOutboundKey = key;
    window.setTimeout(function () {
      lastOutboundKey = "";
    }, 1500);
    if (typeof global.gtag !== "function") return;
    global.gtag("event", pkg.event, {
      language: currentLang(),
      page_origin: location.pathname + location.search,
      package_name: pkg.name
    });
  }

  function syncOpenCards() {
    var grid = document.querySelector("#buquebus-escapadas .home-uruguay-destinations__cards");
    if (!grid) return;
    grid.classList.toggle(
      "buquebus-cards--any-open",
      Boolean(grid.querySelector(".card.is-open"))
    );
  }

  function setPackageOpen(card, open) {
    if (!card) return;
    var btn = card.querySelector("[data-buquebus-more]");
    var panel = card.querySelector(".buquebus-card__panel");
    var moreLabel = card.querySelector(".buquebus-card__more-label-more");
    var lessLabel = card.querySelector(".buquebus-card__more-label-less");
    card.classList.toggle("is-open", open);
    if (panel) {
      panel.classList.toggle("is-open", open);
      panel.setAttribute("aria-hidden", open ? "false" : "true");
      if (open) panel.removeAttribute("inert");
      else panel.setAttribute("inert", "");
    }
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (moreLabel) moreLabel.hidden = open;
    if (lessLabel) lessLabel.hidden = !open;
    syncOpenCards();
  }

  function bindMore() {
    document.querySelectorAll("[data-buquebus-more]").forEach(function (btn) {
      if (btn.dataset.buquebusMoreBound === "1") return;
      btn.dataset.buquebusMoreBound = "1";
      var card = btn.closest(".card");
      setPackageOpen(card, false);
      btn.addEventListener("click", function () {
        setPackageOpen(card, !card.classList.contains("is-open"));
      });
    });
  }

  function bindTriggers(root) {
    (root || document).querySelectorAll("[data-buquebus-package]").forEach(function (el) {
      if (el.dataset.buquebusBound === "1") return;
      el.dataset.buquebusBound = "1";
      el.addEventListener("click", function (event) {
        if (el.id === "buquebusModalContinue") return;
        event.preventDefault();
        openDialog(el.getAttribute("data-buquebus-package"));
      });
    });
  }

  function closeHamburger() {
    var menu = document.querySelector(".hamburger-menu");
    if (menu) {
      menu.style.display = "none";
      menu.classList.remove("open", "active");
    }
    document.body.classList.remove("menu-open");
  }

  function bindNav() {
    document.querySelectorAll("[data-buquebus-nav]").forEach(function (el) {
      if (el.dataset.buquebusNavBound === "1") return;
      el.dataset.buquebusNavBound = "1";
      el.addEventListener(
        "click",
        function (event) {
          var target = document.getElementById("buquebus-escapadas");
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          closeHamburger();
          if (!target) return;
          target.scrollIntoView({ behavior: "smooth", block: "start" });
          if (history.replaceState) {
            history.replaceState(
              null,
              "",
              location.pathname + location.search + "#buquebus-escapadas"
            );
          }
        },
        true
      );
    });
  }

  function init() {
    ensureDialog();
    bindTriggers(document);
    bindMore();
    bindNav();
    document.addEventListener("sacramento:setLanguage", function () {
      applyTranslations(dialog);
      applyTranslations(document.getElementById("buquebus-escapadas"));
      if (activePackage) fillDialog(activePackage);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  global.sacramentoOpenBuquebusPackage = openDialog;
  global.__SACRAMENTO_BUQUEBUS_URL__ = BUQUEBUS_URL;
})(typeof window !== "undefined" ? window : globalThis);
