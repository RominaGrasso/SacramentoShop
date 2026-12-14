/**
 * User admin UI. Relies on session cookies + CSRF header from admin.js.
 */
(function () {
  const ROLE_LABELS = {
    admin: "Administrador",
    operations: "Operaciones",
    finance: "Finanzas",
    guide: "Guía"
  };

  function el(id) {
    return document.getElementById(id);
  }

  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s == null ? "" : String(s);
    return d.innerHTML;
  }

  function api() {
    return window.SacramentoOpsAdmin || {};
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

  function showStatus(message, kind) {
    const box = el("status-msg");
    if (!box) return;
    box.hidden = false;
    box.dataset.kind = kind || "";
    box.textContent = message;
  }

  function syncCreateNameFields() {
    const guide = el("ops-user-guide");
    const first = el("ops-user-first-name");
    const last = el("ops-user-last-name");
    const hint = el("ops-user-name-hint");
    if (!guide || !first || !last) return;
    const opt = guide.options[guide.selectedIndex];
    const linked = Boolean(guide.value);
    first.disabled = linked;
    last.disabled = linked;
    first.required = !linked;
    if (hint) {
      hint.hidden = !linked;
      hint.textContent = linked
        ? `Se usará el nombre del perfil de guía: ${opt ? opt.textContent.replace(/ \(vinculado\)$/, "") : ""}.`
        : "";
    }
  }

  async function loadGuides() {
    const select = el("ops-user-guide");
    if (!select) return;
    try {
      const data = await opsFetch("/api/ops/users/guides");
      const current = select.value;
      select.innerHTML = '<option value="">—</option>';
      (data.items || []).forEach((g) => {
        const opt = document.createElement("option");
        opt.value = g.id;
        opt.textContent = g.display_name + (g.user_id ? " (vinculado)" : "");
        select.appendChild(opt);
      });
      select.value = current;
      syncCreateNameFields();
    } catch {
      /* finance/guide cannot list */
    }
  }

  async function loadUsers() {
    const tbody = el("ops-users-tbody");
    if (!tbody) return;
    const data = await opsFetch("/api/ops/users");
    tbody.innerHTML = "";
    (data.items || []).forEach((u) => {
      const tr = document.createElement("tr");
      const fromGuide = u.nameFromGuide ? " (perfil de guía)" : "";
      tr.innerHTML = `
        <td>${esc(u.email)}</td>
        <td><input class="admin-inline-input js-first" data-id="${esc(u.id)}" type="text" value="${esc(u.firstName || "")}" aria-label="Nombre${fromGuide}"/></td>
        <td><input class="admin-inline-input js-last" data-id="${esc(u.id)}" type="text" value="${esc(u.lastName || "")}" aria-label="Apellido"/></td>
        <td><span class="admin-badge">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
        <td>
          <select class="js-role" data-id="${esc(u.id)}" aria-label="Cambiar rol">
            <option value="admin"${u.role === "admin" ? " selected" : ""}>Administrador</option>
            <option value="operations"${u.role === "operations" ? " selected" : ""}>Operaciones</option>
            <option value="finance"${u.role === "finance" ? " selected" : ""}>Finanzas</option>
            <option value="guide"${u.role === "guide" ? " selected" : ""}>Guía</option>
          </select>
        </td>
        <td>${u.isActive ? "sí" : "no"}</td>
        <td>${esc(u.guideName || (u.guideId ? "vinculado" : "—"))}</td>
        <td>
          <button type="button" class="admin-link-btn js-save-name" data-id="${esc(u.id)}">Guardar nombre</button>
          · <button type="button" class="admin-link-btn js-toggle" data-id="${esc(u.id)}" data-active="${u.isActive ? "1" : "0"}">${u.isActive ? "Desactivar" : "Activar"}</button>
          · <button type="button" class="admin-link-btn js-revoke" data-id="${esc(u.id)}">Revocar sesiones</button>
        </td>`;
      tbody.appendChild(tr);
    });
    tbody.querySelectorAll(".js-toggle").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const active = btn.getAttribute("data-active") === "1";
        await opsFetch(`/api/ops/users/${btn.getAttribute("data-id")}`, {
          method: "PATCH",
          json: { isActive: !active }
        });
        await loadUsers();
      });
    });
    tbody.querySelectorAll(".js-role").forEach((sel) => {
      sel.addEventListener("change", async () => {
        try {
          await opsFetch(`/api/ops/users/${sel.getAttribute("data-id")}`, {
            method: "PATCH",
            json: { role: sel.value }
          });
          await loadUsers();
        } catch (e) {
          showStatus(e.message || "No se pudo cambiar el rol.", "error");
          await loadUsers();
        }
      });
    });
    tbody.querySelectorAll(".js-save-name").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-id");
        const row = btn.closest("tr");
        const firstName = row.querySelector(".js-first")?.value || "";
        const lastName = row.querySelector(".js-last")?.value || "";
        try {
          await opsFetch(`/api/ops/users/${id}`, {
            method: "PATCH",
            json: { firstName, lastName }
          });
          showStatus("Nombre actualizado.", "ok");
          await loadUsers();
        } catch (e) {
          showStatus(e.message || "No se pudo guardar el nombre.", "error");
        }
      });
    });
    tbody.querySelectorAll(".js-revoke").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await opsFetch(`/api/ops/users/${btn.getAttribute("data-id")}/revoke-sessions`, {
          method: "POST",
          json: {}
        });
        await loadUsers();
      });
    });
  }

  function bind() {
    const form = el("ops-user-create-form");
    const guide = el("ops-user-guide");
    if (guide) guide.addEventListener("change", syncCreateNameFields);
    if (form) {
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        try {
          const guideId = el("ops-user-guide").value || null;
          const created = await opsFetch("/api/ops/users", {
            method: "POST",
            json: {
              email: el("ops-user-email").value,
              role: el("ops-user-role").value,
              firstName: guideId ? undefined : el("ops-user-first-name").value,
              lastName: guideId ? undefined : el("ops-user-last-name").value,
              guideId
            }
          });
          form.reset();
          syncCreateNameFields();
          await loadUsers();
          await loadGuides();
          showStatus(
            created.resetUrl
              ? `Invitación local (sin email): ${created.resetUrl}`
              : created.inviteSent
                ? "Invitación enviada."
                : "Usuario creado. Invitación mockeada (sin correo)."
          );
        } catch (e) {
          showStatus(e.message || "No se pudo crear.", "error");
        }
      });
    }
  }

  bind();
  window.addEventListener("ops-auth-ready", (ev) => {
    const role = ev.detail?.role;
    if (role === "admin" || role === "operations") {
      loadUsers().catch(() => {});
      loadGuides().catch(() => {});
    }
  });
})();
