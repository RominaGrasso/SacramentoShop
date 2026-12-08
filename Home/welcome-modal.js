/**
 * One-time welcome message after the first language selection.
 * Requires language-init.js; loaded by language-prompt.js.
 */
(function () {
  "use strict";

  const WELCOME_KEY = "sacramentoWelcomeSeen";
  const VALID = new Set(["en", "es", "pt"]);

  const COPY = {
    es: {
      title: "💙 Tu reserva genera impacto local",
      item1Icon: "🌎",
      item1: "Apoya a guías locales",
      item2Icon: "🤝",
      item2: "Apoya a emprendedores locales",
      item3Icon: "🐾",
      item3: "Ayuda a financiar iniciativas de bienestar animal",
      howTitle: "Reservar es muy fácil",
      howStep1: "Elegí tu actividad",
      howStep2: "Personas",
      howStep3: "¿Traslado?",
      howStep4: "Reservá",
      howNote1: "El link de pago se genera automáticamente.",
      howNote2: "Una vez realizado el pago, tu experiencia queda reservada.",
      cta: "Explorar experiencias",
    },
    en: {
      title: "💙 Your booking creates local impact",
      item1Icon: "🌎",
      item1: "Supports local guides",
      item2Icon: "🤝",
      item2: "Supports local entrepreneurs",
      item3Icon: "🐾",
      item3: "Helps fund animal welfare initiatives",
      howTitle: "Booking is very easy",
      howStep1: "Choose your activity",
      howStep2: "People",
      howStep3: "Transfer?",
      howStep4: "Book",
      howNote1: "The payment link is generated automatically.",
      howNote2: "Once payment is completed, your experience is booked.",
      cta: "Explore experiences",
    },
    pt: {
      title: "💙 Sua reserva gera impacto local",
      item1Icon: "🌎",
      item1: "Apoia guias locais",
      item2Icon: "🤝",
      item2: "Apoia empreendedores locais",
      item3Icon: "🐾",
      item3: "Ajuda a financiar iniciativas de bem-estar animal",
      howTitle: "Reservar é muito fácil",
      howStep1: "Escolha sua atividade",
      howStep2: "Pessoas",
      howStep3: "Traslado?",
      howStep4: "Reserve",
      howNote1: "O link de pagamento é gerado automaticamente.",
      howNote2: "Depois do pagamento, sua experiência fica reservada.",
      cta: "Explorar experiências",
    },
  };

  function welcomeSeen() {
    try {
      return localStorage.getItem(WELCOME_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function markWelcomeSeen() {
    try {
      localStorage.setItem(WELCOME_KEY, "1");
    } catch (_) {
      /* ignore */
    }
  }

  function copyFor(lang) {
    const safe = VALID.has(lang) ? lang : "en";
    return COPY[safe] || COPY.en;
  }

  function emitWelcome(name) {
    document.dispatchEvent(new CustomEvent(name));
  }

  function closeWelcome(overlay) {
    markWelcomeSeen();
    overlay.classList.remove("active");
    overlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("sacramento-welcome-modal-open");
    emitWelcome("sacramento:welcomeClosed");
    window.setTimeout(() => overlay.remove(), 280);
  }

  function prefersReducedMotion() {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (_) {
      return false;
    }
  }

  function stickyHeaderOffset() {
    const header = document.querySelector("header");
    if (!header) return 12;
    const pos = window.getComputedStyle(header).position;
    if (pos === "fixed" || pos === "sticky") {
      return Math.ceil(header.getBoundingClientRect().height) + 10;
    }
    return 12;
  }

  function excursionsTitle() {
    return (
      document.getElementById("home-excursions-title") ||
      document.getElementById("experiences")
    );
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function animateScrollTo(destY, duration) {
    const startY = window.pageYOffset;
    const distance = destY - startY;
    if (Math.abs(distance) < 2) return;
    const start = performance.now();
    function step(now) {
      const t = Math.min(1, (now - start) / duration);
      window.scrollTo(0, startY + distance * easeInOutCubic(t));
      if (t < 1) window.requestAnimationFrame(step);
    }
    window.requestAnimationFrame(step);
  }

  function scrollHomeToExcursions() {
    const target = excursionsTitle();
    if (!target) return;

    const offset = stickyHeaderOffset();
    target.style.scrollMarginTop = offset + "px";
    const destY = Math.max(0, target.getBoundingClientRect().top + window.pageYOffset - offset);

    if (prefersReducedMotion()) {
      window.scrollTo(0, destY);
      return;
    }

    const distance = Math.abs(destY - window.pageYOffset);
    const duration = Math.max(800, Math.round(distance * 0.7));
    animateScrollTo(destY, duration);
  }

  function mountWelcome(lang) {
    if (welcomeSeen() || document.getElementById("sacramentoWelcomeModal")) return;

    const c = copyFor(lang);
    const overlay = document.createElement("div");
    overlay.id = "sacramentoWelcomeModal";
    overlay.className = "sacramento-welcome-modal active";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "sacramentoWelcomeModalTitle");
    overlay.setAttribute("aria-hidden", "false");

    overlay.innerHTML = `
      <div class="sacramento-welcome-modal__box">
        <p class="sacramento-welcome-modal__brand">Sacramento Adventures</p>
        <h2 id="sacramentoWelcomeModalTitle">${c.title}</h2>
        <ul class="sacramento-welcome-modal__list">
          <li><span aria-hidden="true" class="sacramento-welcome-modal__list-icon">${c.item1Icon}</span><span>${c.item1}</span></li>
          <li><span aria-hidden="true" class="sacramento-welcome-modal__list-icon">${c.item2Icon}</span><span>${c.item2}</span></li>
          <li><span aria-hidden="true" class="sacramento-welcome-modal__list-icon">${c.item3Icon}</span><span>${c.item3}</span></li>
        </ul>
        <div class="sacramento-welcome-modal__howto">
          <p class="sacramento-welcome-modal__howto-title">${c.howTitle}</p>
          <ol class="sacramento-welcome-modal__steps">
            <li>${c.howStep1}</li>
            <li>${c.howStep2}</li>
            <li>${c.howStep3}</li>
            <li>${c.howStep4}</li>
          </ol>
          <p class="sacramento-welcome-modal__howto-note">${c.howNote1}<br>${c.howNote2}</p>
        </div>
        <button type="button" class="sacramento-welcome-modal__cta" data-welcome-dismiss>
          ${c.cta}
        </button>
      </div>
    `;

    overlay.querySelector("[data-welcome-dismiss]").addEventListener("click", () => {
      closeWelcome(overlay);
      if (!excursionsTitle()) return;
      window.setTimeout(scrollHomeToExcursions, 260);
    });

    document.body.appendChild(overlay);
    document.body.classList.add("sacramento-welcome-modal-open");
    overlay.querySelector(".sacramento-welcome-modal__cta").focus();
    emitWelcome("sacramento:welcomeShown");
  }

  function maybeShowWelcome(lang, delay) {
    if (welcomeSeen()) {
      emitWelcome("sacramento:welcomeSkipped");
      return;
    }
    const safe = VALID.has(lang) ? lang : "en";
    const wait = typeof delay === "number" ? delay : 320;
    window.setTimeout(() => mountWelcome(safe), wait);
  }

  window.sacramentoMaybeShowWelcome = maybeShowWelcome;

  if (window.__SACRAMENTO_PENDING_WELCOME_LANG__) {
    maybeShowWelcome(window.__SACRAMENTO_PENDING_WELCOME_LANG__);
    delete window.__SACRAMENTO_PENDING_WELCOME_LANG__;
  }

  function isGateway() {
    if (typeof window.sacramentoIsLanguageGatewayPath === "function") {
      return window.sacramentoIsLanguageGatewayPath();
    }
    const p = String(window.location.pathname || "/").replace(/\/+$/, "") || "/";
    return p === "/" || p === "/index.html";
  }

  function languagePromptOpen() {
    if (document.documentElement.classList.contains("sacramento-awaiting-lang")) return true;
    const el = document.getElementById("sacramentoLanguagePrompt");
    return Boolean(el && el.classList.contains("active"));
  }

  function displayLang() {
    if (typeof window.sacramentoGetDisplayLanguage === "function") {
      const lang = window.sacramentoGetDisplayLanguage();
      if (VALID.has(lang)) return lang;
    }
    if (typeof window.sacramentoGetLocaleFromPath === "function") {
      const lang = window.sacramentoGetLocaleFromPath();
      if (VALID.has(lang)) return lang;
    }
    if (typeof window.getStoredLanguage === "function") {
      const lang = window.getStoredLanguage();
      if (VALID.has(lang)) return lang;
    }
    try {
      const stored = localStorage.getItem("selectedLanguage");
      if (VALID.has(stored)) return stored;
    } catch (_) {
      /* ignore */
    }
    return "en";
  }

  function initPendingWelcome() {
    if (isGateway()) return;
    if (welcomeSeen()) {
      emitWelcome("sacramento:welcomeSkipped");
      return;
    }
    if (languagePromptOpen()) return;
    maybeShowWelcome(displayLang(), 0);
  }

  document.addEventListener("sacramento:languageChosen", (event) => {
    const lang = event && event.detail && event.detail.language;
    maybeShowWelcome(VALID.has(lang) ? lang : displayLang());
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initPendingWelcome, { once: true });
  } else {
    initPendingWelcome();
  }
})();
