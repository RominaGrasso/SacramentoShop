(function () {
  "use strict";

  const POLL_MS = 60000;
  const el = (id) => document.getElementById(id);
  const api = () => window.SacramentoOpsAdmin || {};

  let currentUser = null;
  let timer = null;
  let inFlight = false;
  let items = [];

  function visible() {
    return document.visibilityState === "visible";
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[character]));
  }

  function formatWhen(value) {
    if (!value) return "";
    return new Intl.DateTimeFormat("es-UY", {
      timeZone: "America/Montevideo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(new Date(value));
  }

  async function notifyFetch(path, options = {}) {
    const response = api().fetchOps
      ? await api().fetchOps(path, options)
      : await fetch(`${api().getApiBase()}${path}`, {
        method: options.method || "GET",
        credentials: "include",
        headers: api().apiHeaders(options.json ? { "Content-Type": "application/json" } : {}),
        body: options.json ? JSON.stringify(options.json) : undefined
      });
    if (!api().fetchOps) api().captureCsrfFromResponse?.(response);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Error ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function render(data) {
    const root = el("ops-notifications");
    const count = el("ops-notifications-count");
    const list = el("ops-notifications-list");
    if (!root || !list) return;
    root.hidden = !currentUser;
    items = data?.items || [];
    const unread = Number(data?.unreadCount || 0);
    if (count) {
      count.hidden = unread < 1;
      count.textContent = unread > 99 ? "99+" : String(unread);
    }
    if (!items.length) {
      list.innerHTML = '<li class="ops-bell-empty">No hay notificaciones.</li>';
      return;
    }
    list.innerHTML = items.map((item) => {
      const unreadItem = !item.readAt;
      const open = item.relatedDepartureId && item.payload?.canOpen;
      const highlight = item.highlight ? " is-highlight" : "";
      return `<li class="ops-bell-item${unreadItem ? " is-unread" : " is-read"}${highlight}">
        <div>
          <p class="ops-bell-title">${esc(item.title)}</p>
          <p class="ops-bell-body">${esc(item.body)}</p>
          <time datetime="${esc(item.createdAt)}">${esc(formatWhen(item.createdAt))}</time>
        </div>
        <div class="ops-bell-actions">
          ${unreadItem ? `<button type="button" data-notification-read="${esc(item.id)}">Marcar como leída</button>` : ""}
          ${open ? `<button type="button" data-notification-open="${esc(item.relatedDepartureId)}">Ver actividad</button>` : ""}
        </div>
      </li>`;
    }).join("");
  }

  async function refresh() {
    if (!currentUser || inFlight || document.hidden) return;
    inFlight = true;
    try {
      const data = await notifyFetch("/api/ops/notifications");
      render(data);
      window.dispatchEvent(new CustomEvent("ops-notifications-sync", { detail: data }));
    } catch (error) {
      if (error.status === 401) stop();
    } finally {
      inFlight = false;
    }
  }

  function start() {
    stopTimer();
    render({ items: [], unreadCount: 0 });
    refresh();
    timer = window.setInterval(() => {
      if (!currentUser || !visible()) return;
      refresh();
    }, POLL_MS);
  }

  function stopTimer() {
    if (timer) window.clearInterval(timer);
    timer = null;
  }

  function stop() {
    currentUser = null;
    stopTimer();
    inFlight = false;
    items = [];
    const panel = el("ops-notifications-panel");
    const toggle = el("ops-notifications-toggle");
    if (panel) panel.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    render({ items: [], unreadCount: 0 });
    const root = el("ops-notifications");
    if (root) root.hidden = true;
  }

  function togglePanel(force) {
    const panel = el("ops-notifications-panel");
    const toggle = el("ops-notifications-toggle");
    if (!panel || !toggle) return;
    const open = force == null ? panel.hidden : force;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function openRelated(departureId) {
    if (!departureId) return;
    togglePanel(false);
    if (currentUser?.role === "guide") {
      window.dispatchEvent(new CustomEvent("ops-open-guide-activity", { detail: { activityId: departureId } }));
      return;
    }
    document.querySelector('[data-ops-module="agenda"]')?.click();
  }

  function bind() {
    el("ops-notifications-toggle")?.addEventListener("click", () => togglePanel());
    el("ops-notifications-read-all")?.addEventListener("click", async () => {
      if (!items.some((item) => !item.readAt)) return;
      const data = await notifyFetch("/api/ops/notifications/read", { method: "PATCH", json: { all: true } });
      render(data);
    });
    el("ops-notifications-list")?.addEventListener("click", async (event) => {
      const read = event.target.closest("[data-notification-read]");
      const open = event.target.closest("[data-notification-open]");
      if (read) {
        const data = await notifyFetch("/api/ops/notifications/read", {
          method: "PATCH",
          json: { ids: [read.dataset.notificationRead] }
        });
        render(data);
      }
      if (open) openRelated(open.dataset.notificationOpen);
    });
    document.addEventListener("click", (event) => {
      const root = el("ops-notifications");
      if (root && !root.contains(event.target)) togglePanel(false);
    });
    window.addEventListener("focus", () => {
      if (currentUser) refresh();
    });
    document.addEventListener("visibilitychange", () => {
      if (visible() && currentUser) refresh();
    });
    window.addEventListener("ops-reservation-changed", () => {
      if (currentUser) refresh();
    });
    window.addEventListener("ops-guide-availability-changed", () => {
      if (currentUser) refresh();
    });
    window.addEventListener("ops-auth-ready", (event) => {
      currentUser = event.detail || null;
      if (currentUser) start();
      else stop();
    });
  }

  bind();
})();
