/**
 * Admin pagos + ops auth. Sesión en cookie httpOnly (nunca localStorage/sessionStorage).
 * Cargar payments-api-config.js antes de este script.
 * Override opcional: window.SACRAMENTO_ADMIN_API_BASE
 */
(function () {
  const CSRF_COOKIE = "sacramento_ops_csrf";
  let latestReportCsv = "";
  let currentUser = null;
  let csrf = null;

  const RESTAURANT_RULES = [
    { restaurant: "Bruma", patterns: ["bruma"] },
    { restaurant: "Las Liebres", patterns: ["liebres"] },
    { restaurant: "Meson", patterns: ["meson"] },
    { restaurant: "No aplica / Tours", patterns: ["walkingtour", "walking", "bike", "tour", "plaza", "day", "night"] }
  ];

  function getApiBase() {
    if (typeof window !== "undefined" && window.SacramentoPaymentsApi?.resolveAdminApiBase) {
      return window.SacramentoPaymentsApi.resolveAdminApiBase();
    }
    if (typeof window === "undefined") return "";
    if (window.SACRAMENTO_ADMIN_API_BASE) {
      return String(window.SACRAMENTO_ADMIN_API_BASE).replace(/\/+$/, "");
    }
    const host = window.location?.hostname || "";
    if (host === "localhost" || host === "127.0.0.1") {
      return `http://${host}:8787`;
    }
    return "";
  }

  function readCookie(name) {
    const parts = String(document.cookie || "").split(";");
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx < 0) continue;
      const key = part.slice(0, idx).trim();
      if (key !== name) continue;
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
    return "";
  }

  function csrfClient() {
    if (!csrf) {
      csrf = globalThis.SacramentoOpsCsrf.createOpsCsrfClient({
        fetch: (...args) => fetch(...args),
        readCookie,
        getApiBase
      });
    }
    return csrf;
  }

  function getCsrf() {
    return csrfClient().getCsrf();
  }

  function captureCsrfFromResponse(res) {
    csrfClient().captureCsrfFromResponse(res);
  }

  async function refreshCsrf() {
    return csrfClient().refreshCsrf();
  }

  async function fetchOps(path, options = {}) {
    return csrfClient().fetchOps(path, options);
  }

  function apiHeaders(extra) {
    return csrfClient().apiHeaders(extra);
  }

  function el(id) {
    return document.getElementById(id);
  }

  function showView(name) {
    const login = name === "login";
    if (el("view-login")) el("view-login").hidden = !login;
    const authedPanels = [
      "view-payments",
      "view-ops-dashboard",
      "view-ops-reservations",
      "view-ops-agenda",
      "view-ops-guides",
      "view-ops-providers",
      "view-ops-imports",
      "view-ops-profitability",
      "view-ops-settings",
      "view-ops-guide-gate",
      "view-detail"
    ];
    authedPanels.forEach((id) => {
      const node = el(id);
      if (!node) return;
      if (login) node.hidden = true;
    });
    if (name === "payments" && el("view-payments")) el("view-payments").hidden = false;
    if (name === "dashboard" && el("view-ops-dashboard")) el("view-ops-dashboard").hidden = false;
    if (name === "guide" && el("view-ops-guide-gate")) el("view-ops-guide-gate").hidden = false;
  }

  function setStatus(msg, kind) {
    const box = el("status-msg");
    if (!box) return;
    box.textContent = msg || "";
    box.dataset.kind = kind || "";
    box.hidden = !msg;
  }

  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s == null ? "" : String(s);
    return d.innerHTML;
  }

  function normalizeText(v) {
    return String(v || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "");
  }

  function inferRestaurant(experienceRaw) {
    const exp = normalizeText(experienceRaw);
    for (const rule of RESTAURANT_RULES) {
      if (rule.patterns.some((p) => exp.includes(normalizeText(p)))) {
        return rule.restaurant;
      }
    }
    return "No aplica / Tours";
  }

  function enrichPaymentRow(row) {
    return {
      ...row,
      restaurant: inferRestaurant(row.experience)
    };
  }

  async function apiLogin(email, password) {
    const base = getApiBase();
    const res = await fetch(`${base}/api/ops/auth/login`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    captureCsrfFromResponse(res);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Login failed (${res.status})`);
    }
    return data;
  }

  async function apiMe() {
    const base = getApiBase();
    const res = await fetch(`${base}/api/ops/auth/me`, {
      credentials: "include",
      headers: apiHeaders()
    });
    captureCsrfFromResponse(res);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return null;
    return data;
  }

  async function apiLogout() {
    const base = getApiBase();
    await fetch(`${base}/api/ops/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: "{}"
    }).catch(() => {});
  }

  async function apiFetchPayments(params) {
    const base = getApiBase();
    const q = new URLSearchParams();
    if (params.status) q.set("status", params.status);
    if (params.experience) q.set("experience", params.experience);
    if (params.q) q.set("q", params.q);
    if (params.from) q.set("from", params.from);
    if (params.to) q.set("to", params.to);
    if (params.limit) q.set("limit", params.limit);
    if (params.offset) q.set("offset", params.offset);
    if (params.sort) q.set("sort", params.sort);
    if (params.order) q.set("order", params.order);

    const res = await fetch(`${base}/api/payments/admin/payments?${q.toString()}`, {
      credentials: "include",
      headers: apiHeaders()
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new Error("SESSION_EXPIRED");
    }
    if (res.status === 403) {
      throw new Error("FORBIDDEN");
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function apiFetchAllPayments(params) {
    const limit = 500;
    let offset = 0;
    let total = Infinity;
    const all = [];
    while (offset < total) {
      const data = await apiFetchPayments({ ...params, limit, offset });
      const items = Array.isArray(data.items) ? data.items : [];
      all.push(...items);
      total = Number(data.total) || items.length;
      if (items.length === 0) break;
      offset += items.length;
      if (items.length < limit) break;
    }
    return all;
  }

  async function apiFetchPaymentDetail(sessionId) {
    const base = getApiBase();
    const res = await fetch(`${base}/api/payments/admin/payments/${encodeURIComponent(sessionId)}`, {
      credentials: "include",
      headers: apiHeaders()
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new Error("SESSION_EXPIRED");
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function readFilters() {
    return {
      status: el("filter-status")?.value?.trim() || "",
      experience: el("filter-experience")?.value?.trim() || "",
      restaurant: el("filter-restaurant")?.value?.trim() || "",
      q: el("filter-q")?.value?.trim() || "",
      from: el("filter-from")?.value?.trim() || "",
      to: el("filter-to")?.value?.trim() || "",
      limit: el("filter-limit")?.value || "100",
      sort: el("filter-sort")?.value || "updatedAt",
      order: el("filter-order")?.value || "desc"
    };
  }

  function applyRestaurantFilter(items, restaurant) {
    if (!restaurant) return items;
    return items.filter((x) => String(x.restaurant || "") === String(restaurant));
  }

  function renderRows(items) {
    const tbody = el("payments-tbody");
    if (!tbody) return;
    tbody.innerHTML = "";
    if (!items || items.length === 0) {
      const tr = document.createElement("tr");
      tr.innerHTML =
        '<td colspan="12" class="admin-empty">No hay pagos que coincidan con los filtros.</td>';
      tbody.appendChild(tr);
      return;
    }
    for (const row of items) {
      const tr = document.createElement("tr");
      const url = row.paymentUrl || "";
      const attempts = Number.isFinite(Number(row.attemptsCount)) ? Number(row.attemptsCount) : 0;
      const sessionId = row.sessionId || "";
      tr.innerHTML = `
        <td>${esc(row.createdAt || "—")}</td>
        <td>${esc(row.updatedAt || "—")}</td>
        <td>${esc(row.experience || "—")}</td>
        <td>${esc(row.restaurant || "—")}</td>
        <td>${esc(row.people != null ? row.people : "—")}</td>
        <td>${esc(row.amount != null ? row.amount : "—")}</td>
        <td>${esc(row.currency || "—")}</td>
        <td><span class="admin-badge">${esc(row.status || "—")}</span></td>
        <td>${esc(attempts)}</td>
        <td class="mono">${esc(sessionId || "—")}</td>
        <td class="url-cell">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` : "—"}</td>
        <td>${sessionId ? `<button type="button" class="admin-link-btn js-open-detail" data-session-id="${esc(sessionId)}">Ver detalle</button>` : "—"}</td>
      `;
      tbody.appendChild(tr);
    }
    tbody.querySelectorAll(".js-open-detail").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await openPaymentDetail(btn.dataset.sessionId || "");
      });
    });
  }

  function detailCard(label, value) {
    return `<div class="admin-detail-item"><span class="k">${esc(label)}</span><span class="v">${esc(value || "—")}</span></div>`;
  }

  function formatCardText(card) {
    if (!card || typeof card !== "object") return "—";
    const parts = [];
    if (card.brand) parts.push(card.brand);
    if (card.maskedNumber) parts.push(card.maskedNumber);
    else if (card.last4) parts.push(`****${card.last4}`);
    return parts.join(" · ") || "—";
  }

  function formatPlexoRawValue(value) {
    if (value === undefined || value === null || value === "") return "—";
    return String(value);
  }

  function formatPlexoAttemptResult(raw) {
    if (!raw || typeof raw !== "object") return "—";
    const parts = [];
    if (raw.transactionResultText) parts.push(String(raw.transactionResultText));
    if (raw.transactionMessage && raw.transactionMessage !== raw.transactionResultText) {
      parts.push(String(raw.transactionMessage));
    }
    if (raw.issuerMessage) parts.push(`Issuer: ${raw.issuerMessage}`);
    if (raw.errorMessage) parts.push(`Error: ${raw.errorMessage}`);
    return parts.length ? parts.join(" · ") : "—";
  }

  function renderAttemptRows(attempts) {
    const tbody = el("attempts-tbody");
    tbody.innerHTML = "";
    if (!attempts || attempts.length === 0) {
      const tr = document.createElement("tr");
      tr.innerHTML =
        '<td colspan="13" class="admin-empty">Aún no hay intentos registrados por webhook para este pago.</td>';
      tbody.appendChild(tr);
      return;
    }
    const ordered = [...attempts].sort((a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime());
    for (const a of ordered) {
      const raw = a.raw && typeof a.raw === "object" ? a.raw : {};
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${esc(a.at || "—")}</td>
        <td>${esc(a.status || "—")}</td>
        <td>${esc(a.source || "—")}</td>
        <td>${esc(a.gateway || "—")}</td>
        <td class="mono">${esc(formatPlexoRawValue(raw.purchaseStatus))}</td>
        <td class="mono">${esc(formatPlexoRawValue(raw.transactionCode))}</td>
        <td>${esc(formatPlexoAttemptResult(raw))}</td>
        <td class="mono">${esc(formatPlexoRawValue(raw.paymentInstrumentStatus))}</td>
        <td class="mono">${esc(formatPlexoRawValue(raw.authorizationCode))}</td>
        <td>${esc(formatCardText(a.card))}</td>
        <td>${esc(a.card?.holderName || a.payer?.name || "—")}</td>
        <td>${esc(a.issuer?.name || a.issuer?.id || raw.paymentInstrumentIssuer || raw.cardIssuer || "—")}</td>
        <td class="mono">${esc(a.reference || "—")}</td>
      `;
      tbody.appendChild(tr);
    }
  }

  function renderPlexoDiagnosticSummary(attempts) {
    const box = el("detail-plexo-diagnostics");
    if (!box) return;
    const webhookAttempts = (attempts || []).filter((a) => a?.source === "webhook_plexo");
    const latest = webhookAttempts.sort(
      (a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime()
    )[0];
    if (!latest?.raw || typeof latest.raw !== "object") {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    const raw = latest.raw;
    box.hidden = false;
    box.innerHTML = [
      "<h3>Diagnóstico Plexo (último webhook)</h3>",
      '<div class="admin-detail-grid">',
      detailCard("Purchase.Status", raw.purchaseStatus),
      detailCard("TransactionCode", raw.transactionCode),
      detailCard("TransactionResultText", raw.transactionResultText),
      detailCard("TransactionMessage", raw.transactionMessage),
      detailCard("PaymentInstrument.Status", raw.paymentInstrumentStatus),
      detailCard("PaymentInstrument.Brand", raw.paymentInstrumentBrand),
      detailCard("PaymentInstrument.Issuer", raw.paymentInstrumentIssuer),
      detailCard("AuthorizationCode", raw.authorizationCode),
      detailCard("ResponseCode", raw.responseCode),
      detailCard("Action", raw.action),
      detailCard("ResultCode (envelope)", raw.resultCode),
      detailCard("ErrorMessage", raw.errorMessage),
      detailCard("IssuerMessage", raw.issuerMessage),
      "</div>",
      `<pre class="admin-raw-json mono">${esc(JSON.stringify(raw, null, 2))}</pre>`
    ].join("");
  }

  function renderPaymentDetail(item) {
    const summary = el("detail-summary");
    summary.innerHTML = [
      detailCard("Session ID", item.sessionId),
      detailCard("Estado link", item.status),
      detailCard("Estado pago", item.paymentStatus),
      detailCard("Plexo TransactionCode", item.plexoResultCode),
      detailCard("Intentos webhook", item.attemptsCount),
      detailCard("Experiencia", item.experience),
      detailCard("Restoran", inferRestaurant(item.experience)),
      detailCard("Monto", `${item.amount ?? "—"} ${item.currency || ""}`.trim()),
      detailCard("Personas", item.people),
      detailCard("Creado", item.createdAt),
      detailCard("Actualizado", item.updatedAt),
      detailCard("Fingerprint", item.fingerprint)
    ].join("");
    const attempts = Array.isArray(item.paymentAttempts) ? item.paymentAttempts : [];
    renderAttemptRows(attempts);
    renderPlexoDiagnosticSummary(attempts);
    el("view-detail").hidden = false;
  }

  async function openPaymentDetail(sessionId) {
    if (!sessionId) return;
    setStatus("", "");
    try {
      const data = await apiFetchPaymentDetail(sessionId);
      renderPaymentDetail(data.item || {});
    } catch (e) {
      if (e.message === "SESSION_EXPIRED") {
        setStatus("Sesión expirada o token inválido. Iniciá sesión de nuevo.", "error");
        showView("login");
        return;
      }
      setStatus(e.message || "No se pudo cargar el detalle del pago.", "error");
    }
  }

  async function loadPayments() {
    setStatus("", "");
    el("btn-refresh").disabled = true;
    try {
      const f = readFilters();
      const data = await apiFetchPayments(f);
      const enriched = (data.items || []).map(enrichPaymentRow);
      const filtered = applyRestaurantFilter(enriched, f.restaurant);
      el("payments-meta").textContent = `Mostrando ${filtered.length || 0} de ${data.total ?? 0} (offset ${data.offset ?? 0})`;
      renderRows(filtered);
      el("view-detail").hidden = true;
    } catch (e) {
      if (e.message === "SESSION_EXPIRED") {
        setStatus("Sesión expirada o token inválido. Iniciá sesión de nuevo.", "error");
        showView("login");
      } else {
        setStatus(e.message || "Error de red o del servidor.", "error");
      }
    } finally {
      el("btn-refresh").disabled = false;
    }
  }

  function csvEscape(v) {
    const s = String(v == null ? "" : v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function toCsv(rows) {
    const headers = ["fecha", "restoran", "experiencia", "personas", "monto", "moneda", "estado", "sessionId", "paymentUrl"];
    const lines = [headers.join(",")];
    for (const row of rows) {
      lines.push(
        [
          csvEscape(row.updatedAt || row.createdAt || ""),
          csvEscape(row.restaurant || ""),
          csvEscape(row.experience || ""),
          csvEscape(row.people ?? ""),
          csvEscape(row.amount ?? ""),
          csvEscape(row.currency || ""),
          csvEscape(row.status || ""),
          csvEscape(row.sessionId || ""),
          csvEscape(row.paymentUrl || "")
        ].join(",")
      );
    }
    return lines.join("\n");
  }

  function downloadCsv(content, filename) {
    const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderReport(rows) {
    const wrap = el("report-wrap");
    const summary = el("report-summary");
    const tbody = el("report-tbody");
    summary.innerHTML = "";
    tbody.innerHTML = "";
    if (!rows.length) {
      wrap.hidden = false;
      summary.innerHTML = '<div class="admin-report-card"><h4>Sin resultados</h4><p>No hay pagos para ese filtro.</p></div>';
      return;
    }

    const byRestaurant = new Map();
    rows.forEach((r) => {
      const key = r.restaurant || "No aplica / Tours";
      if (!byRestaurant.has(key)) byRestaurant.set(key, { count: 0, people: 0, amount: 0 });
      const agg = byRestaurant.get(key);
      agg.count += 1;
      agg.people += Number(r.people) || 0;
      agg.amount += Number(r.amount) || 0;
    });

    byRestaurant.forEach((agg, restaurant) => {
      const card = document.createElement("div");
      card.className = "admin-report-card";
      card.innerHTML = `
        <h4>${esc(restaurant)}</h4>
        <p>Pagos: <strong>${agg.count}</strong></p>
        <p>Personas: <strong>${agg.people}</strong></p>
        <p>Total estimado: <strong>USD ${agg.amount.toFixed(2)}</strong></p>
      `;
      summary.appendChild(card);
    });

    rows
      .slice()
      .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime())
      .forEach((row) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td>${esc(row.updatedAt || row.createdAt || "—")}</td>
          <td>${esc(row.restaurant || "—")}</td>
          <td>${esc(row.experience || "—")}</td>
          <td>${esc(row.people != null ? row.people : "—")}</td>
          <td>${esc(row.amount != null ? row.amount : "—")}</td>
          <td>${esc(row.currency || "—")}</td>
          <td>${esc(row.status || "—")}</td>
          <td class="mono">${esc(row.sessionId || "—")}</td>
        `;
        tbody.appendChild(tr);
      });
    wrap.hidden = false;
  }

  async function generateReport() {
    setStatus("", "");
    const btnGenerate = el("btn-generate-report");
    const btnDownload = el("btn-download-report");
    btnGenerate.disabled = true;
    try {
      const f = readFilters();
      const all = await apiFetchAllPayments(f);
      const enriched = all.map(enrichPaymentRow);
      const filtered = applyRestaurantFilter(enriched, f.restaurant);
      renderReport(filtered);
      latestReportCsv = toCsv(filtered);
      btnDownload.disabled = filtered.length === 0;
      setStatus(`Reporte generado: ${filtered.length} registros.`, "ok");
    } catch (e) {
      if (e.message === "SESSION_EXPIRED") {
        setStatus("Sesión expirada o token inválido. Iniciá sesión de nuevo.", "error");
        showView("login");
      } else {
        setStatus(e.message || "No se pudo generar el reporte.", "error");
      }
    } finally {
      btnGenerate.disabled = false;
    }
  }

  function greetingFor(user) {
    const first = user?.givenName || user?.firstName;
    return first ? `¡Hola, ${first}!` : "¡Hola!";
  }

  function applySession(data) {
    currentUser = data?.user || null;
    csrfClient().setMemoryToken(readCookie(CSRF_COOKIE) || data?.csrf || csrfClient().getCsrf());
    if (el("ops-user-label")) {
      if (currentUser) {
        const name = currentUser.fullName || currentUser.displayName || currentUser.email;
        const role = currentUser.roleLabel || currentUser.role;
        el("ops-user-label").textContent = `${name} · ${role}`;
      } else {
        el("ops-user-label").textContent = "";
      }
    }
    const hello = greetingFor(currentUser);
    if (el("ops-dashboard-hello")) el("ops-dashboard-hello").textContent = hello;
    if (el("ops-guide-hello")) el("ops-guide-hello").textContent = hello;
    if (el("btn-logout")) el("btn-logout").hidden = !currentUser;
    window.dispatchEvent(new CustomEvent("ops-auth-ready", { detail: currentUser }));
  }

  async function enterAuthenticated(data) {
    applySession(data);
    if (currentUser?.role === "guide") {
      showView("guide");
      return;
    }
    showView("dashboard");
  }

  function init() {
    showView("login");
    apiMe()
      .then((data) => {
        if (data?.user) return enterAuthenticated(data);
        return null;
      })
      .catch(() => {});

    el("login-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      setStatus("", "");
      const u = el("login-user").value;
      const p = el("login-pass").value;
      el("btn-login").disabled = true;
      try {
        const data = await apiLogin(u, p);
        await enterAuthenticated(data);
      } catch (e) {
        setStatus(e.message || "No se pudo iniciar sesión.", "error");
      } finally {
        el("btn-login").disabled = false;
      }
    });

    const forgot = el("login-forgot-form");
    if (forgot) {
      forgot.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const email = el("login-forgot-email")?.value || el("login-user")?.value;
        try {
          const res = await fetch(`${getApiBase()}/api/ops/auth/forgot`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "No se pudo enviar el enlace.");
          if (data.resetUrl) {
            setStatus(`Entorno local (sin email): ${data.resetUrl}`, "ok");
          } else {
            setStatus("Si la cuenta existe, vas a recibir un enlace para definir la contraseña.", "ok");
          }
        } catch (e) {
          setStatus(e.message || "No se pudo enviar el enlace.", "error");
        }
      });
    }

    el("btn-logout").addEventListener("click", async () => {
      await apiLogout();
      applySession(null);
      csrfClient().setMemoryToken("");
      showView("login");
      setStatus("", "");
      if (el("view-detail")) el("view-detail").hidden = true;
      if (el("report-wrap")) el("report-wrap").hidden = true;
    });

    document.querySelectorAll('[data-ops-module="payments"]').forEach((btn) => {
      btn.addEventListener("click", () => loadPayments());
    });
    el("btn-refresh").addEventListener("click", () => loadPayments());
    el("btn-generate-report").addEventListener("click", () => generateReport());
    el("btn-download-report").addEventListener("click", () => {
      if (!latestReportCsv) return;
      const d = new Date().toISOString().slice(0, 10);
      downloadCsv(latestReportCsv, `reporte-pagos-${d}.csv`);
    });

    ["filter-status", "filter-experience", "filter-restaurant", "filter-q", "filter-from", "filter-to", "filter-limit", "filter-sort", "filter-order"].forEach(
      (id) => {
        const node = el(id);
        if (node) {
          node.addEventListener("change", () => loadPayments());
          if (id === "filter-q") {
            node.addEventListener("keydown", (ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                loadPayments();
              }
            });
          }
        }
      }
    );
  }

  window.SacramentoOpsAdmin = {
    getApiBase,
    apiHeaders,
    getCsrf,
    captureCsrfFromResponse,
    refreshCsrf,
    fetchOps
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
