/**
 * Modular Admin chrome. Session cookies live in admin.js; this only switches panels.
 */
(function () {
  let currentRole = "";
  const PANELS = {
    payments: "view-payments",
    dashboard: "view-ops-dashboard",
    reservations: "view-ops-reservations",
    agenda: "view-ops-agenda",
    guides: "view-ops-guides",
    providers: "view-ops-providers",
    imports: "view-ops-imports",
    profitability: "view-ops-profitability",
    settings: "view-ops-settings",
    guide: "view-ops-guide-gate"
  };

  function $(id) {
    return document.getElementById(id);
  }

  function isPaymentsVisible() {
    const payments = $("view-payments");
    return Boolean(payments && !payments.hidden);
  }

  function setModule(name) {
    const login = $("view-login");
    if (login && !login.hidden && name !== "payments") {
      return;
    }
    Object.entries(PANELS).forEach(([key, id]) => {
      const node = $(id);
      if (!node) return;
      const hidden = key !== name;
      if (node.hidden !== hidden) node.hidden = hidden;
    });
    const detail = $("view-detail");
    if (detail && name !== "payments") detail.hidden = true;
    document.querySelectorAll("[data-ops-module]").forEach((btn) => {
      const on = btn.getAttribute("data-ops-module") === name;
      if (on) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
      btn.classList.toggle("is-active", on);
    });
  }

  function syncNavVisibility() {
    const nav = $("ops-module-nav");
    const login = $("view-login");
    if (!nav) return;
    const loggedIn = login ? login.hidden : true;
    nav.hidden = !loggedIn || currentRole === "guide";
    document.querySelectorAll('[data-ops-module="imports"]').forEach((btn) => {
      btn.hidden = !loggedIn || !["admin", "operations"].includes(currentRole);
    });
    if (loggedIn && $("view-payments") && !$("view-payments").hidden) {
      setModule("payments");
    } else if (loggedIn && $("view-ops-dashboard") && !$("view-ops-dashboard").hidden) {
      setModule("dashboard");
    }
  }

  document.querySelectorAll("[data-ops-module]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setModule(btn.getAttribute("data-ops-module"));
    });
  });

  const login = $("view-login");
  const payments = $("view-payments");
  if (login && typeof MutationObserver === "function") {
    new MutationObserver(syncNavVisibility).observe(login, { attributes: true, attributeFilter: ["hidden"] });
  }
  if (payments && typeof MutationObserver === "function") {
    new MutationObserver(() => {
      if (isPaymentsVisible()) setModule("payments");
      syncNavVisibility();
    }).observe(payments, { attributes: true, attributeFilter: ["hidden"] });
  }
  syncNavVisibility();
  window.addEventListener("ops-auth-ready", (ev) => {
    currentRole = ev.detail?.role || "";
    syncNavVisibility();
  });
})();
