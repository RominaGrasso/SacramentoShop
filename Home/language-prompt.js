/**
 * First-visit language picker. Requires language-init.js first.
 * On "/" shows the overlay for new visitors and redirects returning users to /{lang}/.
 * Localized routes skip the overlay; URL locale wins for display.
 */
(function () {
  "use strict";

  const VALID = new Set(["en", "es", "pt"]);

  const PROMPT_COPY = {
    en: {
      title: "Choose your language",
      subtitle: "Select how you want to browse Sacramento Adventures.",
      en: "English",
      es: "Spanish",
      pt: "Portuguese"
    },
    es: {
      title: "Elegí tu idioma",
      subtitle: "Seleccioná cómo querés ver Sacramento Adventures.",
      en: "Inglés",
      es: "Español",
      pt: "Portugués"
    },
    pt: {
      title: "Escolha seu idioma",
      subtitle: "Selecione como deseja ver o Sacramento Adventures.",
      en: "Inglês",
      es: "Espanhol",
      pt: "Português"
    }
  };

  function detectUiLanguage() {
    if (typeof window.detectLanguageFromNavigator === "function") {
      return window.detectLanguageFromNavigator();
    }
    return "en";
  }

  function hasChosen() {
    if (typeof window.hasUserChosenLanguage === "function") {
      return window.hasUserChosenLanguage();
    }
    try {
      return localStorage.getItem("sacramentoLanguageChosen") === "1";
    } catch (_) {
      return false;
    }
  }

  function pathLocale() {
    if (typeof window.sacramentoGetLocaleFromPath === "function") {
      return window.sacramentoGetLocaleFromPath();
    }
    return null;
  }

  function isGateway() {
    if (typeof window.sacramentoIsLanguageGatewayPath === "function") {
      return window.sacramentoIsLanguageGatewayPath();
    }
    const p = (window.location.pathname || "/").replace(/\/+$/, "") || "/";
    return p === "/" || p === "/index.html";
  }

  function copyForUi() {
    const ui = detectUiLanguage();
    return PROMPT_COPY[ui] || PROMPT_COPY.en;
  }

  function suffix() {
    return (window.location.search || "") + (window.location.hash || "");
  }

  function applyLanguage(safe, persist) {
    document.documentElement.lang = safe;
    window.__SACRAMENTO_ACTIVE_LANG__ = safe;
    document.documentElement.classList.remove("sacramento-awaiting-lang");
    document.documentElement.classList.add("sacramento-lang-ready");

    if (typeof window.sacramentoSetViewLanguage === "function") {
      window.sacramentoSetViewLanguage(safe);
    }

    if (typeof window.sacramentoSetLanguage === "function") {
      window.sacramentoSetLanguage(safe, { persist: Boolean(persist) });
    } else if (persist) {
      window.__SACRAMENTO_PENDING_LANG__ = safe;
    }

    if (typeof window.sacramentoApplyPageIcons === "function") {
      window.sacramentoApplyPageIcons();
    } else if (typeof window.sacramentoInitHomeCardMetaIcons === "function") {
      window.sacramentoInitHomeCardMetaIcons();
    } else if (typeof window.sacramentoRunPageI18nBoot === "function") {
      window.sacramentoRunPageI18nBoot();
    }
  }

  function chooseLanguage(lang) {
    const safe = VALID.has(lang) ? lang : "en";
    if (typeof window.sacramentoPersistLanguageChoice === "function") {
      window.sacramentoPersistLanguageChoice(safe);
    } else {
      try {
        localStorage.setItem("selectedLanguage", safe);
        localStorage.setItem("sacramentoLanguageChosen", "1");
      } catch (_) {
        /* ignore */
      }
      if (typeof window.sacramentoMarkLanguageChosen === "function") {
        window.sacramentoMarkLanguageChosen();
      }
    }

    const overlay = document.getElementById("sacramentoLanguagePrompt");
    if (overlay) {
      overlay.classList.remove("active");
      overlay.setAttribute("aria-hidden", "true");
      window.setTimeout(() => overlay.remove(), 280);
    }
    document.body.classList.remove("sacramento-language-prompt-open");

    if (isGateway() || pathLocale()) {
      const destPath = isGateway()
        ? "/" + safe + "/"
        : typeof window.sacramentoLocalizedPathForLang === "function"
          ? window.sacramentoLocalizedPathForLang(safe)
          : "/" + safe + "/";
      window.location.assign(destPath + suffix());
      return;
    }

    applyLanguage(safe, true);

    document.dispatchEvent(
      new CustomEvent("sacramento:languageChosen", { detail: { language: safe } })
    );

    if (typeof window.sacramentoMaybeShowWelcome === "function") {
      window.sacramentoMaybeShowWelcome(safe);
    } else {
      window.__SACRAMENTO_PENDING_WELCOME_LANG__ = safe;
    }

    if (typeof window.sacramentoBootHomePage === "function") {
      window.sacramentoBootHomePage();
    } else {
      window.__SACRAMENTO_NEEDS_BOOT_HOME__ = true;
    }
  }

  function mountPrompt() {
    if (hasChosen() || pathLocale() || document.getElementById("sacramentoLanguagePrompt")) return;

    const c = copyForUi();
    const overlay = document.createElement("div");
    overlay.id = "sacramentoLanguagePrompt";
    overlay.className = "sacramento-language-prompt active";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "sacramentoLanguagePromptTitle");
    overlay.setAttribute("aria-hidden", "false");

    overlay.innerHTML = `
      <div class="sacramento-language-prompt__box">
        <p class="sacramento-language-prompt__brand">Sacramento Adventures</p>
        <h2 id="sacramentoLanguagePromptTitle">${c.title}</h2>
        <p class="sacramento-language-prompt__subtitle">${c.subtitle}</p>
        <div class="sacramento-language-prompt__options">
          <button type="button" class="sacramento-language-prompt__option" data-lang="en">
            <svg aria-hidden="true" class="lang-flag-icon" focusable="false" height="13" width="18"><use href="/Assets/icons/nav-header.svg#flag-us"></use></svg>
            <span>${c.en}</span>
          </button>
          <button type="button" class="sacramento-language-prompt__option" data-lang="es">
            <svg aria-hidden="true" class="lang-flag-icon" focusable="false" height="13" width="18"><use href="/Assets/icons/nav-header.svg#flag-uy"></use></svg>
            <span>${c.es}</span>
          </button>
          <button type="button" class="sacramento-language-prompt__option" data-lang="pt">
            <svg aria-hidden="true" class="lang-flag-icon" focusable="false" height="13" width="18"><use href="/Assets/icons/nav-header.svg#flag-br"></use></svg>
            <span>${c.pt}</span>
          </button>
        </div>
      </div>
    `;

    overlay.querySelectorAll("[data-lang]").forEach((btn) => {
      btn.addEventListener("click", () => chooseLanguage(btn.getAttribute("data-lang")));
    });

    document.body.appendChild(overlay);
    document.body.classList.add("sacramento-language-prompt-open");
  }

  function applyDisplayLanguage() {
    const lang = typeof window.sacramentoGetDisplayLanguage === "function"
      ? window.sacramentoGetDisplayLanguage()
      : "en";
    if (!VALID.has(lang)) return;
    applyLanguage(lang, false);
  }

  function redirectGatewayIfChosen() {
    if (!isGateway() || !hasChosen()) return false;
    const stored =
      typeof window.getStoredLanguage === "function"
        ? window.getStoredLanguage()
        : null;
    if (!VALID.has(stored)) return false;
    window.location.replace("/" + stored + "/" + suffix());
    return true;
  }

  function init() {
    if (pathLocale()) {
      document.documentElement.classList.add("sacramento-lang-ready");
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", applyDisplayLanguage, { once: true });
      } else {
        applyDisplayLanguage();
      }
      return;
    }

    if (redirectGatewayIfChosen()) return;

    if (hasChosen()) {
      document.documentElement.classList.add("sacramento-lang-ready");
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", applyDisplayLanguage, { once: true });
      } else {
        applyDisplayLanguage();
      }
      return;
    }

    document.documentElement.classList.add("sacramento-awaiting-lang");

    if (document.body) {
      mountPrompt();
    } else {
      document.addEventListener("DOMContentLoaded", mountPrompt, { once: true });
    }
  }

  init();

  const promptScript = document.currentScript;
  if (promptScript?.src && !isGateway()) {
    const welcomeSrc = promptScript.src.replace(/language-prompt\.js(\?.*)?$/i, "welcome-modal.js$1");
    if (welcomeSrc !== promptScript.src && !document.querySelector('script[src*="welcome-modal.js"]')) {
      const welcomeScript = document.createElement("script");
      welcomeScript.src = welcomeSrc;
      welcomeScript.async = false;
      document.head.appendChild(welcomeScript);
    }
  }
})();
