(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const dialog = $("ops-people-dialog");
  if (!dialog) return;
  const form = $("ops-people-form");
  const fields = $("ops-people-fields");
  const read = $("ops-people-read");
  const edit = $("ops-people-edit");
  const close = $("ops-people-close");
  const save = $("ops-people-save");
  const title = $("ops-people-dialog-title");
  const confirmBox = $("ops-people-confirm");
  const confirmTitle = $("ops-people-confirm-title");
  const confirmAccept = $("ops-people-confirm-accept");
  const tabs = $("ops-people-tabs");
  const tabGeneral = $("ops-people-tab-general");
  const tabAssigned = $("ops-people-tab-assigned");
  const assigned = $("ops-people-assigned");
  const assignedFilters = $("ops-people-assigned-filters");
  const assignedMessage = $("ops-people-assigned-message");
  const assignedList = $("ops-people-assigned-list");
  const assignedMetrics = $("ops-people-assigned-metrics");
  const UPLOADED = "@uploaded";
  const ROOT = "/api/ops/people";
  const LANGUAGES = { es: "Español", en: "Inglés", pt: "Portugués" };
  const PORTAL = { not_linked: "Sin cuenta vinculada", active: "Activo", inactive: "Inactivo", pending: "Invitación pendiente" };
  const COLLABORATION = { commercial: "Comercial", service: "Servicio", both: "Comercial y servicio" };
  const CURRENCIES = { USD: "USD", UYU: "UYU" };
  const UNITS = {
    guides: { passenger: "Por persona", activity: "Importe fijo por servicio" },
    providers: { passenger: "Por persona", service: "Importe fijo por servicio" }
  };
  const LEGACY_UNITS = { hour: "Por hora (tarifa anterior)", group: "Por grupo (tarifa anterior)" };
  const DISPLAY_DATE = new Intl.DateTimeFormat("es-UY", { timeZone: "America/Montevideo", dateStyle: "short", timeStyle: "short" });
  const DISPLAY_AMOUNT = new Intl.NumberFormat("es-UY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const PANELS = Object.fromEntries(["guides", "providers"].map((kind) => {
    const node = $(`view-ops-${kind}`);
    const control = (name) => node.querySelector(`[data-people-${name}]`);
    return [kind, {
      node, content: control("content"), access: control("access"), newButton: control("new"),
      message: control("message"), table: control("table"), body: node.querySelector("tbody"),
      search: control("search"), status: control("status"), retry: control("retry"),
      items: null, request: null
    }];
  }));
  let canManage = false;
  let current = null;

  const array = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
  const text = (value) => esc(value || "—");
  const searchKey = (value) => String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const labelFor = (labels, key, fallback = "—") => Object.hasOwn(labels, key) ? labels[key] : fallback;
  const endpoint = (kind, id) => `${ROOT}/${kind}${id == null ? "" : `/${encodeURIComponent(id)}`}`;
  const isGuide = (ctx) => ctx.kind === "guides";
  const entityLabel = (kind) => kind === "guides" ? "Guía" : "Proveedor";
  const names = (item) => {
    if (item.firstName || item.lastName) return [item.firstName || "", item.lastName || ""];
    const [first = "", ...rest] = String(item.displayName || "").trim().split(/\s+/);
    return [first, rest.join(" ")];
  };
  const itemName = (kind, item) => kind === "guides" ? names(item).filter(Boolean).join(" ") : item.name;
  const statusBadge = (active) => `<span class="ops-people-badge${active ? " is-active" : ""}">${active ? "Activo" : "Inactivo"}</span>`;
  const languagesOf = (item) => array(item.languages).map((v) => labelFor(LANGUAGES, v)).filter((v) => v !== "—").join(", ");
  const permissionError = "Solo Administrador y Operaciones pueden gestionar estas fichas.";

  function whatsappNumber(phone) {
    if (!/^(?:\+|00)?[\d\s().-]+$/.test(phone)) return null;
    const digits = phone.replace(/^(?:\+|00)/, "").replace(/[\s().-]/g, "");
    if (/^(?:\+|00)/.test(phone) || /^598[249]\d{7}$/.test(digits)) {
      return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
    }
    // Uruguay: local mobile numbers accept the national trunk prefix 0.
    const national = digits.replace(/^0(?=9)/, "");
    return /^[249]\d{7}$/.test(national) ? `598${national}` : null;
  }

  async function opsFetch(path, { method = "GET", json, signal } = {}) {
    const api = window.SacramentoOpsAdmin;
    let response;
    try {
      response = api.fetchOps
        ? await api.fetchOps(path, { method, json, signal })
        : await fetch(`${api.getApiBase()}${path}`, {
          method, credentials: "include", headers: api.apiHeaders(json == null ? {} : { "Content-Type": "application/json" }),
          body: json == null ? undefined : JSON.stringify(json), signal
        });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new Error("No se pudo conectar con el servidor. Intentá nuevamente.");
    }
    if (!api.fetchOps) api.captureCsrfFromResponse?.(response);
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const message = response.status === 401 ? "La sesión venció. Volvé a iniciar sesión."
        : response.status === 403 && data?.error === "CSRF inválido."
          ? "La sesión de seguridad venció. Recargá la página e intentá guardar de nuevo."
        : response.status === 403 && data?.error && data.error !== "No autorizado."
          ? data.error
        : response.status === 403 ? permissionError
          : data?.error || "No se pudo completar la operación. Intentá nuevamente.";
      throw Object.assign(new Error(message), { status: response.status, data });
    }
    if (!data) throw new Error("El servidor devolvió una respuesta inesperada.");
    return data;
  }

  function logo(path, uploadedId) {
    if (uploadedId) {
      const source = `${window.SacramentoOpsAdmin.getApiBase()}${endpoint("providers", uploadedId)}/logo`;
      return `<img alt="" class="ops-people-logo" src="${esc(source)}">`;
    }
    if (!path) return "—";
    try {
      const source = new URL(String(path).replace(/^Assets\//i, "/Assets/"), window.location.href);
      if (source.origin !== window.location.origin || !/^https?:$/.test(source.protocol)) return "—";
      return `<img alt="" class="ops-people-logo" loading="lazy" src="${esc(source.href)}">`;
    } catch {
      return "—";
    }
  }

  function renderList(kind) {
    const panel = PANELS[kind];
    if (!panel.items) return;
    const terms = searchKey(panel.search.value).split(/\s+/).filter(Boolean);
    const status = panel.status.value;
    const rows = panel.items.filter((item) =>
      (!status || Boolean(item.isActive) === (status === "active"))
      && terms.every((term) => searchKey(itemName(kind, item)).includes(term))
    ).sort((a, b) => String(itemName(kind, a) || "").localeCompare(String(itemName(kind, b) || ""), "es", { sensitivity: "base" }));
    panel.table.hidden = rows.length === 0;
    panel.body.innerHTML = rows.map((item) => {
      const [first, last] = names(item);
      const name = kind === "guides" ? first || "—" : item.name || "Sin nombre";
      const button = `<button aria-label="${esc(`Ver ficha: ${itemName(kind, item) || "sin nombre"}`)}" class="admin-link-btn" type="button">${esc(name)}</button>`;
      const cells = kind === "guides"
        ? `<td>${button}</td><td>${text(last)}</td><td>${text(languagesOf(item))}</td>`
        : `<td>${logo(item.logoPath, item.hasUploadedLogo && item.id)}</td><td>${button}</td><td>${text(item.contactName)}</td>`;
      return `<tr data-people-id="${esc(item.id)}">${cells}<td>${text(item.phone)}</td><td>${statusBadge(item.isActive)}</td></tr>`;
    }).join("");
    if (!panel.request && panel.retry.hidden) {
      panel.message.textContent = rows.length
        ? `${rows.length} ${kind === "guides" ? (rows.length === 1 ? "guía" : "guías") : (rows.length === 1 ? "proveedor" : "proveedores")}`
        : terms.length || status ? "No hay resultados para esos filtros."
          : kind === "guides" ? "Todavía no hay guías." : "Todavía no hay proveedores.";
    }
  }

  async function loadList(kind) {
    if (!canManage) return;
    const panel = PANELS[kind];
    panel.request?.abort();
    const request = new AbortController();
    panel.request = request;
    panel.retry.hidden = true;
    panel.message.textContent = "Cargando…";
    try {
      const { items } = await opsFetch(endpoint(kind), { signal: request.signal });
      if (panel.request !== request) return;
      panel.items = array(items);
      panel.request = null;
      renderList(kind);
    } catch (error) {
      if (panel.request !== request) return;
      panel.request = null;
      if (error.status === 401 || error.status === 403) {
        panel.items = null;
        panel.body.replaceChildren();
        panel.table.hidden = true;
      }
      panel.message.textContent = error.message;
      panel.retry.hidden = false;
    }
  }

  function showError(message) {
    const node = $("ops-people-error");
    node.textContent = message || "";
    node.hidden = !message;
  }

  function setHeading(ctx, section = "") {
    const label = entityLabel(ctx.kind);
    title.textContent = ctx.id == null ? `Nuevo ${label.toLowerCase()}`
      : itemName(ctx.kind, ctx.item || {}) || `Ficha de ${label.toLowerCase()}`;
    $("ops-people-dialog-meta").innerHTML = [ctx.item ? statusBadge(ctx.item.isActive) : "", esc(section || label)].filter(Boolean).join(" ");
  }

  function setTab(ctx, name, focus = false) {
    ctx.tab = name;
    const showAssigned = name === "assigned";
    for (const [tab, active] of [[tabGeneral, !showAssigned], [tabAssigned, showAssigned]]) {
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    $("ops-people-general").hidden = edit.hidden = showAssigned;
    if (!showAssigned) edit.hidden = ctx.mode !== "read";
    assigned.hidden = !showAssigned;
    dialog.classList.toggle("is-assigned", showAssigned);
    if (focus) (showAssigned ? tabAssigned : tabGeneral).focus();
    if (showAssigned) void loadAssigned(ctx);
    else ctx.assignedRequest?.abort();
  }

  async function loadAssigned(ctx) {
    const schedule = window.SacramentoOpsSchedule;
    ctx.assignedRequest?.abort();
    const request = new AbortController();
    ctx.assignedRequest = request;
    assignedMessage.textContent = "Cargando actividades…";
    const range = schedule.period(ctx.scheduleDate, ctx.scheduleMode);
    assignedList.hidden = false;
    schedule.render(assignedList, [], { range, mode: ctx.scheduleMode, view: ctx.scheduleView });
    const filters = new URLSearchParams({ period: "all", from: range.from, to: range.to });
    const status = assignedFilters.elements.status.value;
    if (status) filters.set("status", status);
    assignedFilters.querySelector("[data-people-schedule-label]").textContent = `${range.label} · ${schedule.TZ}`;
    const singular = { day: "Día", week: "Semana", month: "Mes" }[ctx.scheduleMode];
    assignedFilters.querySelector("[data-people-schedule-prev]").textContent = `${singular} anterior`;
    assignedFilters.querySelector("[data-people-schedule-next]").textContent = `${singular} siguiente`;
    assignedFilters.querySelector("[data-people-schedule-date]").value = ctx.scheduleDate;
    try {
      const { items, summary } = await opsFetch(`${endpoint(ctx.kind, ctx.id)}/activities?${filters}`, { signal: request.signal });
      if (current !== ctx || request.signal.aborted) return;
      const metrics = [["upcoming", "Próximas actividades"], ["completed", "Actividades realizadas"], ["upcomingPassengers", "Pasajeros próximos"]];
      if (isGuide(ctx)) metrics.push(["pendingReview", "Pendientes de revisión"]);
      assignedMetrics.innerHTML = metrics.map(([key, label]) => `<div><strong>${esc(summary[key])}</strong>${label}</div>`).join("");
      schedule.render(assignedList, array(items), {
        range, mode: ctx.scheduleMode, view: ctx.scheduleView,
        onOpen: (reservationId, itemId, button) => void openAssignedReservation(ctx, reservationId, itemId, button)
      });
      assignedList.hidden = false;
      assignedMessage.textContent = items.length ? `${items.length} ${items.length === 1 ? "actividad" : "actividades"}.` : "No hay actividades para esos filtros.";
      if (ctx.returnToReservation) {
        const match = [...assignedList.querySelectorAll("[data-schedule-reservation]")].find((button) =>
          button.dataset.scheduleReservation === ctx.returnToReservation);
        if (match?.closest("details")) match.closest("details").open = true;
        (match || tabAssigned).focus();
        ctx.returnToReservation = null;
      }
    } catch (error) {
      if (current !== ctx || request.signal.aborted) return;
      assignedMetrics.replaceChildren();
      assignedMessage.textContent = error.message;
    }
  }

  async function openPerson(kind, id, trigger) {
    if (!canManage || current) return;
    const ctx = {
      kind, id, trigger, request: new AbortController(), mode: "loading", refs: { activities: [], logos: [] },
      scheduleMode: "week", scheduleView: "calendar", scheduleDate: window.SacramentoOpsSchedule.today()
    };
    current = ctx;
    tabs.hidden = true;
    assignedFilters.reset();
    assignedList.replaceChildren();
    assignedMetrics.replaceChildren();
    assignedList.hidden = true;
    setTab(ctx, "general");
    form.hidden = edit.hidden = confirmBox.hidden = true;
    close.disabled = false;
    showError("");
    read.hidden = false;
    read.innerHTML = '<p class="ops-people-message" role="status">Cargando ficha…</p>';
    setHeading(ctx);
    dialog.showModal();
    title.focus();
    await loadPerson(ctx);
  }

  async function loadPerson(ctx) {
    const options = { signal: ctx.request.signal };
    const [person, activities, logos] = await Promise.allSettled([
      ctx.id == null ? null : opsFetch(endpoint(ctx.kind, ctx.id), options),
      opsFetch("/api/ops/catalog/activities", options),
      isGuide(ctx) ? null : opsFetch(`${ROOT}/logos`, options)
    ]);
    if (current !== ctx) return;
    if (person.status === "rejected" || (ctx.id != null && !person.value?.item)) {
      showError(person.reason?.message || "No se pudo cargar la ficha.");
      read.innerHTML = '<button class="admin-btn secondary" type="button" data-people-retry-detail>Reintentar</button>';
      return;
    }
    ctx.item = person.value?.item || null;
    ctx.refs.activities = array(activities.value?.items).filter((row) => row.id != null && row.name);
    ctx.refs.logos = array(logos.value?.items).filter((row) => row.path && row.name);
    ctx.refError = [activities.status === "rejected" && "las experiencias", logos.status === "rejected" && "los logos"].filter(Boolean).join(" ni ");
    if (ctx.id == null) showEditor(ctx);
    else showRead(ctx);
  }

  function activityName(ctx, id) {
    return ctx.refs.activities.find((row) => String(row.id) === String(id))?.name || "Experiencia no disponible";
  }

  function formatDate(value) {
    const date = new Date(value || NaN);
    return Number.isNaN(date.valueOf()) ? "—" : DISPLAY_DATE.format(date);
  }

  function toDateInput(value) {
    const instant = Date.parse(value);
    return Number.isFinite(instant) ? new Date(instant - 3 * 60 * 60 * 1000).toISOString().slice(0, 23) : "";
  }

  function fromDateInput(value) {
    const instant = Date.parse(`${value}-03:00`);
    return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
  }

  function showRead(ctx, focus = false) {
    ctx.mode = "read";
    ctx.confirm = null;
    tabs.hidden = false;
    setTab(ctx, "general");
    setHeading(ctx);
    showError("");
    confirmBox.hidden = form.hidden = true;
    fields.replaceChildren();
    read.hidden = edit.hidden = false;
    const item = ctx.item;
    const detail = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    const list = (items) => items.length ? `<ul>${items.map((value) => `<li>${esc(value)}</li>`).join("")}</ul>` : "—";
    const [first, last] = names(item);
    const details = isGuide(ctx) ? [
      detail("Nombre", text(first)), detail("Apellido", text(last)),
      detail("Idiomas", text(languagesOf(item))), detail("Portal del guía", text(labelFor(PORTAL, item.portalStatus))),
      detail("Disponibilidad habitual", item.usual?.configured
        ? list(Object.entries(item.usual.week || {}).map(([day, slots]) => {
          const label = (window.SacramentoOpsAvailability?.DAYS || []).find(([id]) => id === day)?.[1] || day;
          return slots.length ? `${label}: ${slots.map((slot) => `${slot.start}–${slot.end}`).join(", ")}` : `${label}: no disponible`;
        }))
        : "No configurada"),
      detail("Excepciones · hora de Montevideo", list(array(item.exceptions || item.unavailability).map((range) =>
        `${range.kind === "available" ? "Disponible" : "No disponible"} · ${formatDate(range.startsAt)} – ${formatDate(range.endsAt)}${range.notes ? ` · ${range.notes}` : ""}`))),
      detail("Conflictos con actividades asignadas", list(array(item.conflicts).map((conflict) =>
        `${conflict.activityName} · ${formatDate(conflict.startsAt)}`)))
    ] : [
      detail("Nombre", text(item.name)), detail("Logo", logo(item.logoPath, item.hasUploadedLogo && item.id)),
      detail("Contacto", text(item.contactName)), detail("Sitio web", text(item.website)),
      detail("Dirección", text(item.address)), detail("Observaciones internas", text(item.internalNotes)),
      detail("Colaboración", text(labelFor(COLLABORATION, item.collaboration)))
    ];
    const phone = String(item.phone || "").trim();
    const whatsapp = whatsappNumber(phone);
    const phoneMarkup = !isGuide(ctx) && whatsapp
      ? `${text(phone)} · <a href="https://wa.me/${whatsapp}" target="_blank" rel="noopener noreferrer">Abrir WhatsApp</a>` : text(phone);
    details.push(
      detail("Teléfono", phoneMarkup), detail("Email", text(item.email)),
      detail("Experiencias", list(array(item.activityIds).map((id) => activityName(ctx, id)))),
      detail("Tarifas por experiencia", list(array(item.rates).map((rate) => {
        const amount = rate.amount != null && Number.isFinite(Number(rate.amount)) ? DISPLAY_AMOUNT.format(rate.amount) : "—";
        const currency = /^[A-Z]{3}$/.test(rate.currency) ? rate.currency : "";
        return `${activityName(ctx, rate.activityId)} · ${[amount, currency].filter(Boolean).join(" ")} · ${labelFor(UNITS[ctx.kind], rate.unit, labelFor(LEGACY_UNITS, rate.unit))}`;
      })))
    );
    read.innerHTML = `<dl class="res-detail-grid ops-people-details">${details.join("")}</dl>${referenceNotice(ctx)}`;
    if (focus) title.focus();
  }

  function referenceNotice(ctx) {
    return ctx.refError ? `<p class="ops-people-message">No se pudo cargar ${esc(ctx.refError)}. Podés volver a abrir la ficha para reintentar.</p>` : "";
  }

  const option = (value, label, selected) => `<option value="${esc(value)}"${String(selected ?? "") === String(value) ? " selected" : ""}>${esc(label)}</option>`;
  const options = (values, selected) => Object.entries(values).map(([v, label]) => option(v, label, selected)).join("");
  const field = (label, markup) => `<label class="ops-people-field"><span>${label}</span>${markup}</label>`;
  const input = (label, name, value, type = "text", extra = "") => field(label, `<input name="${name}" type="${type}" value="${esc(value)}" ${extra}>`);
  const select = (label, name, markup, extra = "") => field(label, `<select name="${name}" ${extra}>${markup}</select>`);
  const check = (label, name, value, checked) => `<label class="ops-people-check"><input name="${name}" value="${esc(value)}" type="checkbox"${checked ? " checked" : ""}> ${esc(label)}</label>`;
  const editableBlock = (titleText, type, buttonText, rows) => `<fieldset class="ops-people-block">
    <legend>${titleText}</legend><div class="ops-people-rows" data-people-rows="${type}">${rows}</div>
    <button class="admin-btn secondary" type="button" data-people-add="${type}">${buttonText}</button></fieldset>`;

  function activityChoices(ctx, selected) {
    const ids = new Set(array(selected).map(String));
    const catalog = ctx.refs.activities.map((row) => [String(row.id), row.name]);
    const listed = new Set(catalog.map(([id]) => id));
    for (const id of ids) {
      if (!listed.has(id)) catalog.push([id, "Experiencia no disponible"]);
    }
    return catalog;
  }

  function rateRow(ctx, rate = {}) {
    const catalog = activityChoices(ctx, rate.activityId == null ? [] : [rate.activityId]);
    const existingCurrency = rate.currency && !Object.hasOwn(CURRENCIES, rate.currency) ? option(rate.currency, rate.currency, rate.currency) : "";
    return `<div class="ops-people-row ops-people-rate-row" data-people-rate>
      <div>${input("Buscar experiencia para la tarifa", "", "", "search", 'data-rate-search=""')}
      ${select("Experiencia", "rateActivity", option("", "Elegir experiencia", rate.activityId) + catalog.map(([id, name]) => option(id, name, rate.activityId)).join(""), "required")}</div>
      ${input("Importe", "rateAmount", rate.amount, "number", 'min="0" max="9999999999.99" step="0.01" inputmode="decimal" required')}
      ${select("Moneda", "rateCurrency", options(CURRENCIES, rate.currency || "USD") + existingCurrency)}
      ${select("Modalidad", "rateUnit", options(UNITS[ctx.kind], rate.unit || "passenger") +
        (Object.hasOwn(LEGACY_UNITS, rate.unit) ? option(rate.unit, LEGACY_UNITS[rate.unit], rate.unit) : ""))}
      <button class="admin-link-btn" type="button" data-people-remove aria-label="Quitar tarifa">Quitar</button>
    </div>`;
  }

  function rangeRow(range = {}) {
    return `<div class="ops-people-row ops-people-range-row" data-people-range data-start="${esc(range.startsAt)}" data-end="${esc(range.endsAt)}">
      ${select("Tipo", "exceptionKind", option("blocked", "No disponible", range.kind || "blocked") + option("available", "Disponible (excepción)", range.kind))}
      ${input("Desde", "startsAt", toDateInput(range.startsAt), "datetime-local", 'step="60" required')}
      ${input("Hasta", "endsAt", toDateInput(range.endsAt), "datetime-local", 'step="60" required')}
      ${input("Motivo", "exceptionNotes", range.notes || "", "text", 'maxlength="500"')}
      <button class="admin-link-btn" type="button" data-people-remove aria-label="Quitar período">Quitar</button>
    </div>`;
  }

  function showEditor(ctx) {
    ctx.mode = "edit";
    ctx.confirm = null;
    const item = ctx.item || {};
    const [first, last] = names(item);
    const guide = isGuide(ctx);
    const selected = new Set(array(item.activityIds).map(String));
    const activities = activityChoices(ctx, item.activityIds);
    setHeading(ctx, ctx.item ? "Editando ficha" : "");
    showError("");
    read.hidden = edit.hidden = confirmBox.hidden = true;
    form.hidden = false;
    const selectedLogo = item.hasUploadedLogo ? UPLOADED : item.logoPath;
    const logoOptions = ctx.refs.logos.map((row) => option(row.path, row.name, selectedLogo)).join("");
    const unknownLogo = item.logoPath && !ctx.refs.logos.some((row) => row.path === item.logoPath)
      ? option(item.logoPath, "Logo actual (no disponible en el catálogo)", item.logoPath) : "";
    fields.innerHTML = `${referenceNotice(ctx)}<div class="ops-people-grid">
      ${guide ? input("Nombre", "firstName", first, "text", 'maxlength="250"') + input("Apellido", "lastName", last, "text", 'maxlength="250"')
        : input("Nombre", "name", item.name, "text", 'required maxlength="250"') + input("Contacto", "contactName", item.contactName, "text", 'maxlength="250"')}
      ${input("Teléfono", "phone", item.phone, "tel", 'maxlength="250"')}${input("Email", "email", item.email, "email", 'maxlength="254"')}
      ${guide ? "" : input("Sitio web", "website", item.website, "url", 'maxlength="2048" placeholder="https://…"')
        + select("Colaboración", "collaboration", options(COLLABORATION, item.collaboration || "service"))
        + input("Dirección", "address", item.address, "text", 'maxlength="500"')
        + field("Observaciones internas", `<textarea name="internalNotes" maxlength="4000" rows="3">${esc(item.internalNotes)}</textarea>`)}
      ${guide ? `<p class="ops-people-portal"><strong>Portal del guía</strong><br>${esc(labelFor(PORTAL, item.portalStatus, PORTAL.not_linked))}</p>`
        : `<div class="ops-people-logo-field">${select("Logo", "logoPath", option("", "Sin logo", selectedLogo) + logoOptions + unknownLogo +
          (item.hasUploadedLogo ? option(UPLOADED, "Logo cargado actualmente", selectedLogo) : ""))}<span data-people-logo>${logo(item.logoPath, item.hasUploadedLogo && item.id)}</span></div>
          ${field("Cargar un logo nuevo (PNG o JPEG, hasta 512 KB)", '<input name="logoFile" type="file" accept="image/png,image/jpeg">')}`}
      <div class="ops-people-active">${check("Activo", "isActive", "true", item.isActive ?? true)}</div>
    </div>
    ${guide ? `<fieldset class="ops-people-block"><legend>Idiomas</legend><div class="ops-people-checks">
      ${Object.entries(LANGUAGES).map(([value, name]) => check(name, "languages", value, array(item.languages).includes(value))).join("")}
    </div></fieldset>
    <fieldset class="ops-people-block"><legend>Disponibilidad habitual · America/Montevideo</legend>
      ${item.usual?.note ? `<p class="ops-people-message">Nota previa: ${esc(item.usual.note)}</p>` : ""}
      <div data-people-week>${window.SacramentoOpsAvailability.weekHtml(item.usual || { configured: false, week: {} })}</div>
    </fieldset>
    ${editableBlock("Excepciones de disponibilidad", "ranges", "Agregar período", array(item.exceptions || item.unavailability).map(rangeRow).join(""))}` : ""}
    <fieldset class="ops-people-block"><legend>Experiencias</legend>
    ${input("Buscar experiencias", "", "", "search", 'data-activity-search=""')}
    <p class="ops-people-selection" data-activity-selection aria-live="polite"></p>
    <div class="ops-people-checks ops-people-activities">
      ${activities.length ? activities.map(([id, name]) => check(name, "activityIds", id, selected.has(id))).join("") : '<span class="ops-people-message">No hay experiencias disponibles.</span>'}
    </div></fieldset>
    ${editableBlock(guide ? "Honorarios por experiencia (opcional)" : "Costos por experiencia (opcional)", "rates", "Agregar tarifa", array(item.rates).map((rate) => rateRow(ctx, rate)).join(""))}
    <p class="ops-people-message">Estas tarifas no cambian el precio de venta ni los costos ya acordados.</p>`;
    fields.querySelector('[data-people-add="rates"]').disabled = !ctx.refs.activities.length;
    ctx.baseline = formSnapshot();
    ctx.initialPayload = payload(ctx);
    filterExperiences(ctx);
    const week = fields.querySelector("[data-people-week]");
    if (week) window.SacramentoOpsAvailability.bindWeek(week);
    fields.querySelector("input").focus();
  }

  function formSnapshot() {
    const invalidNumbers = [...fields.querySelectorAll('input[type="number"]')].map((node) => node.validity.badInput);
    return JSON.stringify([[...new FormData(form)].map(([name, value]) => [name,
      typeof value === "string" ? value : value.name ? [value.name, value.size, value.lastModified, value.type] : null]), invalidNumbers]);
  }

  function filterExperiences(ctx) {
    const words = searchKey(fields.querySelector("[data-activity-search]")?.value).split(/\s+/);
    const choices = [...fields.querySelectorAll('[name="activityIds"]')];
    for (const choice of choices) choice.closest("label").hidden = !words.every((word) => searchKey(choice.labels[0].textContent).includes(word));
    const selected = choices.filter((choice) => choice.checked).map((choice) => activityName(ctx, choice.value));
    fields.querySelector("[data-activity-selection]").textContent = selected.length ? `Seleccionadas: ${selected.join(" · ")}` : "No hay experiencias seleccionadas.";
  }

  function chooseTab(name) {
    const ctx = current;
    if (!ctx || !ctx.item || ctx.saving || ctx.confirm || ctx.openingReservation || name === ctx.tab) return;
    const show = () => {
      if (ctx.mode === "edit") showRead(ctx);
      setTab(ctx, name, true);
    };
    if (ctx.mode !== "edit" || ctx.baseline === formSnapshot()) show();
    else ask(ctx, {
      title: "¿Descartar cambios?",
      message: "Hay cambios sin guardar. Si cambiás de pestaña, se perderán.",
      label: "Descartar cambios",
      accept: show
    });
  }

  function rangeValue(row, name, original) {
    const value = row.querySelector(`[name="${name}"]`).value;
    const instant = fromDateInput(value);
    // Keep untouched instants exactly, including legacy precision finer than datetime-local supports.
    return instant && Date.parse(instant) === Date.parse(original) ? original : instant;
  }

  function preciseInstant(value) {
    const millis = Date.parse(value);
    const fraction = /\.(\d+)/.exec(value)?.[1] || "";
    return millis + Number(fraction.padEnd(6, "0").slice(3, 6)) / 1000;
  }

  function payload(ctx) {
    const formData = new FormData(form);
    const str = (key) => String(formData.get(key) || "").trim();
    const common = {
      phone: str("phone") || null, email: str("email") || null,
      isActive: formData.has("isActive"), activityIds: formData.getAll("activityIds"),
      rates: [...fields.querySelectorAll("[data-people-rate]")].map((row) => ({
        activityId: row.querySelector('[name="rateActivity"]').value,
        amount: Number(row.querySelector('[name="rateAmount"]').value),
        currency: row.querySelector('[name="rateCurrency"]').value,
        unit: row.querySelector('[name="rateUnit"]').value
      }))
    };
    return isGuide(ctx) ? {
      ...common, firstName: str("firstName"), lastName: str("lastName") || null,
      languages: formData.getAll("languages"),
      usualAvailability: window.SacramentoOpsAvailability.readWeek(fields.querySelector("[data-people-week]")),
      unavailability: [...fields.querySelectorAll("[data-people-range]")].map((row) => ({
        kind: row.querySelector('[name="exceptionKind"]')?.value || "blocked",
        startsAt: rangeValue(row, "startsAt", row.dataset.start),
        endsAt: rangeValue(row, "endsAt", row.dataset.end),
        notes: row.querySelector('[name="exceptionNotes"]')?.value || null
      }))
    } : {
      ...common, name: str("name"), ...(str("logoPath") !== UPLOADED && { logoPath: str("logoPath") || null }),
      contactName: str("contactName") || null, website: str("website") || null, collaboration: str("collaboration"),
      address: str("address") || null, internalNotes: str("internalNotes") || null
    };
  }

  function validate(ctx, body) {
    if (!(isGuide(ctx) ? body.firstName || body.lastName : body.name)) return "Ingresá un nombre.";
    if (body.unavailability?.some(({ startsAt, endsAt }) => !startsAt || !endsAt || preciseInstant(startsAt) >= preciseInstant(endsAt))) {
      return "En cada período, la fecha de fin debe ser posterior al inicio.";
    }
    if (new Set(body.rates.map((rate) => rate.activityId)).size !== body.rates.length) return "Ingresá una sola tarifa por experiencia.";
    return "";
  }

  function ask(ctx, request) {
    ctx.confirm = request;
    form.hidden = true;
    confirmBox.hidden = false;
    confirmTitle.textContent = request.title;
    $("ops-people-confirm-message").textContent = request.message;
    confirmAccept.textContent = request.label;
    confirmTitle.focus();
  }

  function backToEditor(ctx) {
    ctx.confirm = null;
    confirmBox.hidden = true;
    form.hidden = false;
    save.focus();
  }

  function closePerson({ restoreFocus = true } = {}) {
    const ctx = current;
    if (!ctx) return;
    ctx.request.abort();
    ctx.assignedRequest?.abort();
    current = null;
    dialog.classList.remove("is-assigned");
    dialog.close();
    read.replaceChildren();
    fields.replaceChildren();
    if (!restoreFocus) return;
    const panel = PANELS[ctx.kind];
    const updatedTrigger = [...panel.body.rows].find((row) => row.dataset.peopleId === String(ctx.id))?.querySelector("button");
    const target = ctx.trigger.isConnected ? ctx.trigger : updatedTrigger || panel.newButton;
    target.focus();
  }

  function requestClose(cancelEdit = false) {
    const ctx = current;
    if (!ctx || ctx.saving) return;
    if (ctx.confirm) {
      backToEditor(ctx);
      return;
    }
    const discard = () => cancelEdit && ctx.item ? showRead(ctx, true) : closePerson();
    if (ctx.mode !== "edit" || ctx.baseline === formSnapshot()) {
      discard();
      return;
    }
    showError("");
    ask(ctx, {
      title: "¿Descartar cambios?",
      message: "Hay cambios sin guardar. Si los descartás, se perderán.",
      label: "Descartar cambios",
      accept: discard
    });
  }

  function setSaving(ctx, saving) {
    ctx.saving = saving;
    close.disabled = save.disabled = $("ops-people-cancel").disabled = saving;
    fields.inert = saving;
    save.textContent = saving ? "Guardando…" : "Guardar";
  }

  async function savePerson(ctx, body) {
    const wasNew = ctx.id == null;
    showError("");
    setSaving(ctx, true);
    try {
      const { item } = await opsFetch(endpoint(ctx.kind, ctx.id), { method: wasNew ? "POST" : "PATCH", json: body });
      if (current !== ctx) return;
      if (!item || item.id == null) throw new Error("El servidor no devolvió la ficha guardada. Verificá el listado antes de volver a guardar.");
      ctx.id = item.id;
      ctx.item = item;
      const panel = PANELS[ctx.kind];
      if (panel.items) {
        panel.items = [...panel.items.filter((row) => String(row.id) !== String(item.id)), item];
        renderList(ctx.kind);
      }
      showRead(ctx, true);
      void loadList(ctx.kind);
      window.dispatchEvent(new CustomEvent("ops-people-changed", { detail: { kind: ctx.kind, id: item.id } }));
    } catch (error) {
      if (current !== ctx) return;
      if (error.status === 409 && error.data?.code === "CONFIRM_DEACTIVATION" && !body.confirmDeactivate) {
        const futureCount = Number(error.data.futureCount);
        const warning = futureCount === 1 ? "Hay 1 asignación futura asociada."
          : Number.isInteger(futureCount) && futureCount > 1 ? `Hay ${futureCount} asignaciones futuras asociadas.`
            : Number.isInteger(futureCount) && futureCount === 0 ? "No hay asignaciones futuras asociadas." : "Puede haber asignaciones futuras asociadas.";
        ask(ctx, {
          title: `¿Desactivar ${entityLabel(ctx.kind).toLowerCase()}?`,
          message: `${warning} Las asignaciones existentes se conservan; no se reasignan automáticamente.`,
          label: "Confirmar desactivación",
          accept: () => { backToEditor(ctx); void savePerson(ctx, { ...body, confirmDeactivate: true }); }
        });
      } else {
        showError(error.message);
      }
    } finally {
      if (current === ctx) setSaving(ctx, false);
    }
  }

  for (const [kind, panel] of Object.entries(PANELS)) {
    document.querySelector(`[data-ops-module="${kind}"]`).addEventListener("click", () => {
      if (!panel.node.hidden) void loadList(kind);
    });
    panel.newButton.addEventListener("click", () => void openPerson(kind, null, panel.newButton));
    panel.retry.addEventListener("click", () => void loadList(kind));
    panel.search.addEventListener("input", () => renderList(kind));
    panel.status.addEventListener("change", () => renderList(kind));
    panel.body.addEventListener("click", (event) => {
      const row = event.target.closest("tr[data-people-id]");
      if (row) void openPerson(kind, row.dataset.peopleId, row.querySelector("button"));
    });
  }

  read.addEventListener("click", (event) => {
    const button = event.target.closest("[data-people-retry-detail]");
    if (!button || !current) return;
    button.disabled = true;
    showError("");
    void loadPerson(current);
  });
  edit.addEventListener("click", () => { if (current?.mode === "read") showEditor(current); });
  tabGeneral.addEventListener("click", () => chooseTab("general"));
  tabAssigned.addEventListener("click", () => chooseTab("assigned"));
  tabs.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    chooseTab(event.key === "Home" ? "general" : event.key === "End" ? "assigned" :
      current?.tab === "general" ? "assigned" : "general");
  });
  assignedFilters.addEventListener("submit", (event) => {
    event.preventDefault();
    if (current?.tab === "assigned") void loadAssigned(current);
  });
  async function openAssignedReservation(ctx, reservationId, itemId, button) {
    if (current !== ctx || ctx.openingReservation) return;
    ctx.openingReservation = true;
    try {
      await window.SacramentoOpsReservations.openDetail(reservationId, itemId, {
        parentDialog: dialog,
        inertContent: $("ops-people-shell"),
        onError: (message) => { if (current === ctx) assignedMessage.textContent = message; },
        onClose: () => {
          if (current !== ctx) return;
          ctx.returnToReservation = reservationId;
          if (button.isConnected) button.focus();
          void loadAssigned(ctx);
        }
      });
    } finally {
      ctx.openingReservation = false;
    }
  }
  assignedFilters.querySelectorAll("[data-people-schedule-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!current) return;
      current.scheduleMode = button.dataset.peopleScheduleMode;
      assignedFilters.querySelectorAll("[data-people-schedule-mode]").forEach((choice) =>
        choice.setAttribute("aria-pressed", String(choice === button)));
      void loadAssigned(current);
    });
  });
  assignedFilters.querySelectorAll("[data-people-schedule-view]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!current) return;
      current.scheduleView = button.dataset.peopleScheduleView;
      assignedFilters.querySelectorAll("[data-people-schedule-view]").forEach((choice) =>
        choice.setAttribute("aria-pressed", String(choice === button)));
      void loadAssigned(current);
    });
  });
  assignedFilters.querySelector("[data-people-schedule-prev]").addEventListener("click", () => {
    if (!current) return;
    current.scheduleDate = window.SacramentoOpsSchedule.step(current.scheduleDate, current.scheduleMode, -1);
    void loadAssigned(current);
  });
  assignedFilters.querySelector("[data-people-schedule-next]").addEventListener("click", () => {
    if (!current) return;
    current.scheduleDate = window.SacramentoOpsSchedule.step(current.scheduleDate, current.scheduleMode, 1);
    void loadAssigned(current);
  });
  assignedFilters.querySelector("[data-people-schedule-today]").addEventListener("click", () => {
    if (!current) return;
    current.scheduleDate = window.SacramentoOpsSchedule.today();
    void loadAssigned(current);
  });
  assignedFilters.querySelector("[data-people-schedule-date]").addEventListener("change", (event) => {
    if (!current || !event.target.value) return;
    current.scheduleDate = event.target.value;
    void loadAssigned(current);
  });
  assignedFilters.elements.status.addEventListener("change", () => {
    if (current?.tab === "assigned") void loadAssigned(current);
  });
  window.addEventListener("ops-reservation-changed", () => {
    if (current?.tab === "assigned" && !$("ops-people-shell").inert) void loadAssigned(current);
  });
  close.addEventListener("click", () => requestClose());
  $("ops-people-cancel").addEventListener("click", () => requestClose(true));
  $("ops-people-confirm-back").addEventListener("click", () => { if (current?.confirm) backToEditor(current); });
  confirmAccept.addEventListener("click", () => current?.confirm?.accept());
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); requestClose(); });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) requestClose();
  });
  fields.addEventListener("click", (event) => {
    if (current?.mode !== "edit" || current.saving) return;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.peopleAdd) {
      const type = button.dataset.peopleAdd;
      const rows = fields.querySelector(`[data-people-rows="${type}"]`);
      rows.insertAdjacentHTML("beforeend", type === "ranges" ? rangeRow() : rateRow(current));
      rows.lastElementChild.querySelector("input, select").focus();
    } else if (button.hasAttribute("data-people-remove")) {
      const row = button.closest(".ops-people-row");
      const type = row.parentElement.dataset.peopleRows;
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      (next?.querySelector("input, select") || fields.querySelector(`[data-people-add="${type}"]`)).focus();
    }
  });
  fields.addEventListener("change", (event) => {
    if (event.target.name === "logoPath") {
      fields.querySelector('[name="logoFile"]').value = "";
      fields.querySelector("[data-people-logo]").innerHTML = event.target.value === UPLOADED
        ? logo(null, current.id) : logo(event.target.value);
    }
    if (event.target.name === "activityIds") filterExperiences(current);
  });
  fields.addEventListener("input", (event) => {
    if (event.target.matches("[data-activity-search]")) filterExperiences(current);
    if (event.target.matches("[data-rate-search]")) {
      const select = event.target.closest("[data-people-rate]").querySelector('[name="rateActivity"]');
      const selected = select.value;
      const words = searchKey(event.target.value).split(/\s+/);
      const catalog = activityChoices(current, selected ? [selected] : []);
      select.innerHTML = option("", "Elegir experiencia", selected) + catalog
        .filter(([id, name]) => id === selected || words.every((word) => searchKey(name).includes(word)))
        .map(([id, name]) => option(id, name, selected)).join("");
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const ctx = current;
    if (ctx?.mode !== "edit" || ctx.saving || ctx.confirm) return;
    const body = payload(ctx);
    const issue = validate(ctx, body);
    if (issue) { showError(issue); return; }
    const changes = ctx.id == null ? body : Object.fromEntries(Object.entries(body).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(ctx.initialPayload[key])
    ));
    const file = fields.querySelector('[name="logoFile"]')?.files[0];
    if (file) {
      if (!["image/png", "image/jpeg"].includes(file.type) || !file.size || file.size > 512 * 1024) {
        showError("Elegí un PNG o JPEG válido de hasta 512 KB.");
        return;
      }
      setSaving(ctx, true);
      try {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = reject;
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(file);
        });
        if (current !== ctx) return;
        changes.logoUpload = { contentType: file.type, base64: data.split(",", 2)[1] };
      } catch {
        showError("No se pudo leer el archivo seleccionado.");
        return;
      } finally {
        if (current === ctx) setSaving(ctx, false);
      }
    }
    if (!Object.keys(changes).length) { showRead(ctx, true); return; }
    void savePerson(ctx, changes);
  });

  window.addEventListener("ops-auth-ready", (event) => {
    canManage = ["admin", "operations"].includes(event.detail?.role);
    closePerson({ restoreFocus: false });
    for (const [kind, panel] of Object.entries(PANELS)) {
      panel.request?.abort();
      panel.request = panel.items = null;
      panel.body.replaceChildren();
      panel.search.value = panel.status.value = panel.message.textContent = "";
      panel.table.hidden = panel.retry.hidden = true;
      panel.access.hidden = canManage;
      panel.content.hidden = panel.newButton.hidden = !canManage;
      if (canManage && !panel.node.hidden) void loadList(kind);
    }
  });
})();
