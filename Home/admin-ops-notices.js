(function () {
  let role = "";
  let activities = [];

  function el(id) {
    return document.getElementById(id);
  }
  function api() {
    return window.SacramentoOpsAdmin || {};
  }
  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s == null ? "" : String(s);
    return d.innerHTML;
  }
  async function opsFetch(path, options) {
    const base = api().getApiBase ? api().getApiBase() : "";
    const res = api().fetchOps
      ? await api().fetchOps(path, options)
      : await fetch(`${base}${path}`, {
        credentials: "include",
        method: options?.method || "GET",
        headers: api().apiHeaders
          ? api().apiHeaders(options?.json ? { "Content-Type": "application/json" } : {})
          : { "Content-Type": "application/json" },
        body: options?.json ? JSON.stringify(options.json) : undefined
      });
    if (!api().fetchOps) api().captureCsrfFromResponse?.(res);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function resetForm() {
    if (el("ops-notice-id")) el("ops-notice-id").value = "";
    if (el("ops-notice-message")) el("ops-notice-message").value = "";
    if (el("ops-notice-active")) el("ops-notice-active").checked = true;
  }

  async function load() {
    const tbody = el("ops-notices-tbody");
    if (!tbody) return;
    const [act, notices] = await Promise.all([
      opsFetch("/api/ops/catalog/activities"),
      opsFetch("/api/ops/catalog/notices")
    ]);
    activities = act.items || [];
    const select = el("ops-notice-activity");
    if (select) {
      const current = select.value;
      select.innerHTML = activities.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("");
      if ([...select.options].some((o) => o.value === current)) select.value = current;
    }
    if (!notices.items?.length) {
      tbody.innerHTML = `<tr><td class="admin-empty" colspan="4">No hay avisos configurados.</td></tr>`;
      return;
    }
    tbody.innerHTML = notices.items
      .map(
        (n) => `<tr data-id="${esc(n.id)}">
        <td>${esc(n.activityName)}</td>
        <td>${esc(n.message)}</td>
        <td>${n.isActive ? "Activo" : "Inactivo"}</td>
        <td>
          <button type="button" class="admin-link-btn js-edit-notice">Editar</button>
          <button type="button" class="admin-link-btn js-toggle-notice">${n.isActive ? "Desactivar" : "Activar"}</button>
        </td>
      </tr>`
      )
      .join("");
    tbody.querySelectorAll(".js-edit-notice").forEach((btn) => {
      btn.addEventListener("click", () => {
        const row = notices.items.find((n) => n.id === btn.closest("tr").getAttribute("data-id"));
        if (!row) return;
        el("ops-notice-id").value = row.id;
        el("ops-notice-activity").value = row.activityId;
        el("ops-notice-message").value = row.message;
        el("ops-notice-active").checked = row.isActive;
      });
    });
    tbody.querySelectorAll(".js-toggle-notice").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.closest("tr").getAttribute("data-id");
        const row = notices.items.find((n) => n.id === id);
        if (!row) return;
        await opsFetch(`/api/ops/catalog/notices/${id}`, {
          method: "PATCH",
          json: { isActive: !row.isActive, message: row.message }
        });
        await load();
      });
    });
  }

  function bind() {
    if (!el("ops-notice-form")) return;
    el("ops-notice-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const id = el("ops-notice-id").value;
      const body = {
        activityId: el("ops-notice-activity").value,
        message: el("ops-notice-message").value,
        isActive: el("ops-notice-active").checked
      };
      if (id) await opsFetch(`/api/ops/catalog/notices/${id}`, { method: "PATCH", json: body });
      else await opsFetch("/api/ops/catalog/notices", { method: "POST", json: body });
      resetForm();
      await load();
    });
    el("btn-ops-notice-reset")?.addEventListener("click", resetForm);
    document.querySelectorAll('[data-ops-module="settings"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        if (role === "admin" || role === "operations" || role === "finance") {
          load().catch(() => {});
        }
      });
    });
  }

  bind();
  window.addEventListener("ops-auth-ready", (ev) => {
    role = ev.detail?.role || "";
    const form = el("ops-notice-form");
    if (form) form.hidden = role === "finance" || role === "guide";
  });
})();
