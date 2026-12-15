(function () {
  "use strict";

  let active = false;
  let requestId = 0;
  let mode = "week";
  let view = "calendar";
  let items = [];
  let detailRequestId = 0;
  let detailOpener = null;
  let detailActivityId = null;
  let currentActivity = null;
  let recording = false;
  let pendingResult = null;
  let portalSection = "agenda";

  const el = (id) => document.getElementById(id);
  const api = () => window.SacramentoOpsAdmin || {};

  function portalPrefersCompactAgenda() {
    return window.matchMedia("(max-width: 1023px)").matches;
  }

  function syncAgendaPresentation() {
    document.querySelectorAll("[data-guide-agenda-mode]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.guideAgendaMode === mode));
    });
    document.querySelectorAll("[data-guide-agenda-view]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.guideAgendaView === view));
    });
  }

  function applyDefaultAgendaPresentation() {
    mode = "week";
    view = portalPrefersCompactAgenda() ? "board" : "calendar";
    syncAgendaPresentation();
  }

  async function guideFetch(path, options = {}) {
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

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function dateTimeParts(value, durationMinutes) {
    if (!value) return { date: "Fecha pendiente", start: "Horario pendiente", end: "Finalización pendiente" };
    const start = new Date(value);
    const date = new Intl.DateTimeFormat("es-UY", {
      timeZone: "America/Montevideo", weekday: "long", day: "numeric", month: "long", year: "numeric"
    }).format(start);
    const timeFormat = new Intl.DateTimeFormat("es-UY", {
      timeZone: "America/Montevideo", hour: "2-digit", minute: "2-digit", hour12: false
    });
    const end = durationMinutes ? new Date(start.getTime() + Number(durationMinutes) * 60000) : null;
    return { date, start: timeFormat.format(start), end: end ? timeFormat.format(end) : "Finalización pendiente" };
  }

  function statusHex(color) {
    if (!color) return "";
    return typeof color === "string" ? color : color.hex || "";
  }

  function collectionMarkup(collection) {
    if (collection?.kind === "charge") {
      return `<div class="guide-collection guide-collection-charge">
        <strong>Debés cobrarle al pasajero</strong>
        <span class="guide-collection-amount">${esc(collection.currency)} ${esc(collection.amount)}</span>
        <small>El importe corresponde a la reserva completa, no a cada pasajero.</small>
      </div>`;
    }
    if (collection?.kind === "none") {
      return '<div class="guide-collection guide-collection-none"><strong>No debés cobrarle al pasajero</strong></div>';
    }
    return '<div class="guide-collection guide-collection-undefined"><strong>Consultar con administración</strong></div>';
  }

  function resultActions(reservation) {
    if (!reservation.canRecordResult) {
      return '<p class="guide-result-disabled">El resultado se podrá registrar cuando la actividad ya no sea futura.</p>';
    }
    return `<div class="guide-result-actions">
      <button class="admin-btn" data-guide-result="completed" data-item-id="${esc(reservation.itemId)}" type="button">Realizada</button>
      <button class="admin-btn secondary" data-guide-result="no_show" data-item-id="${esc(reservation.itemId)}" type="button">No show</button>
    </div>`;
  }

  function renderActivityDetail(activity) {
    currentActivity = activity;
    pendingResult = null;
    const timing = dateTimeParts(activity.startsAt, activity.durationMinutes);
    const modality = activity.operationKind === "private" ? "Privada" : "Compartida";
    const reservations = activity.reservations || [];
    const hex = statusHex(activity.opsStatusColor);
    const canMarkAll = reservations.length > 1 && reservations.some((reservation) => reservation.canRecordResult);
    el("guide-activity-detail-title").textContent = activity.activityName || "Actividad";
    el("guide-activity-detail-body").innerHTML = `
      ${activity.notice ? `<aside class="guide-detail-notice"><strong>Aviso operativo</strong><p>${esc(activity.notice)}</p></aside>` : ""}
      ${activity.opsStatus === "mixed" ? '<p class="guide-mixed-banner">Esta salida tiene resultados mixtos: algunas reservas están realizadas y otras no.</p>' : ""}
      <dl class="guide-detail-summary">
        <div><dt>Fecha</dt><dd>${esc(timing.date)}</dd></div>
        <div><dt>Horario estimado</dt><dd>${esc(timing.start)} – ${esc(timing.end)}</dd></div>
        <div><dt>Idioma</dt><dd>${esc(window.SacramentoOpsSchedule.LANG[activity.language] || activity.language || "Pendiente")}</dd></div>
        <div><dt>Modalidad</dt><dd>${esc(modality)}</dd></div>
        <div><dt>Pasajeros</dt><dd>${esc(activity.passengerCount ?? "Pendiente")}</dd></div>
        <div><dt>Lugar de inicio</dt><dd>${esc(activity.startLocation || "Pendiente de coordinación")}</dd></div>
        <div><dt>Estado</dt><dd><span class="ops-status-pill"${hex ? ` style="background:${esc(hex)}"` : ""}>${esc(activity.opsStatusLabel || activity.opsStatus)}</span></dd></div>
      </dl>
      ${activity.publicUrl ? `<p><a class="admin-link-btn" href="${esc(activity.publicUrl)}" rel="noopener noreferrer" target="_blank">Ver experiencia pública</a></p>` : ""}
      <section class="guide-detail-reservations" aria-labelledby="guide-detail-reservations-title">
        <h3 id="guide-detail-reservations-title">Reservas de esta actividad</h3>
        ${canMarkAll ? '<button class="admin-btn" data-guide-result-all="completed" type="button">Marcar todas como realizadas</button>' : ""}
        ${reservations.map((reservation) => {
          const location = reservation.startLocationKind === "pickup"
            ? reservation.pickupPoint : reservation.startLocationKind === "meeting" ? reservation.meetingPoint : null;
          const itemHex = statusHex(reservation.opsStatusColor);
          return `<article class="guide-detail-reservation">
            <h4>${esc(reservation.customerName || "Pasajero")}</h4>
            <p><strong>Pasajeros:</strong> ${esc(reservation.passengerCount ?? "Pendiente")}</p>
            <p><strong>Inicio:</strong> ${esc(location || "Pendiente de coordinación")}</p>
            <p><strong>Resultado:</strong> <span class="ops-status-pill"${itemHex ? ` style="background:${esc(itemHex)}"` : ""}>${esc(reservation.opsStatusLabel || reservation.opsStatus || "")}</span></p>
            ${collectionMarkup(reservation.collection)}
            ${reservation.lastObservation ? `<p class="guide-result-note"><strong>Última observación:</strong> ${esc(reservation.lastObservation)}</p>` : ""}
            ${resultActions(reservation)}
          </article>`;
        }).join("") || '<p class="ops-placeholder">No hay reservas activas para mostrar.</p>'}
      </section>
      <p class="guide-result-feedback" hidden id="guide-result-feedback" role="status"></p>
      <div class="guide-result-confirm" hidden id="guide-result-confirm">
        <p id="guide-result-confirm-text"></p>
        <label for="guide-result-observation">Observación (opcional)</label>
        <textarea id="guide-result-observation" maxlength="500" rows="3"></textarea>
        <div class="guide-result-confirm-actions">
          <button class="admin-btn" id="btn-guide-result-confirm" type="button">Confirmar</button>
          <button class="admin-btn secondary" id="btn-guide-result-cancel" type="button">Volver</button>
        </div>
      </div>`;
    bindResultActions();
  }

  function resultFeedback(message, kind) {
    const box = el("guide-result-feedback");
    if (!box) return;
    box.hidden = !message;
    box.textContent = message || "";
    box.className = `guide-result-feedback${kind ? ` is-${kind}` : ""}`;
  }

  function confirmCopy(pending) {
    if (pending.markAll) return "¿Marcar todas las reservas de esta salida como realizadas? El No show de un cliente no se aplica a los demás; esta acción las marca a todas.";
    if (pending.opsStatus === "no_show") {
      return `¿Registrar No show para ${pending.customerName}? El resultado no afectará a las demás reservas de esta salida.`;
    }
    return `¿Registrar esta reserva de ${pending.customerName} como realizada?`;
  }

  function setResultButtonsDisabled(disabled) {
    el("guide-activity-detail-body")?.querySelectorAll("[data-guide-result], [data-guide-result-all], #btn-guide-result-confirm").forEach((button) => {
      button.disabled = disabled;
    });
  }

  function askResultConfirmation(pending) {
    pendingResult = pending;
    const panel = el("guide-result-confirm");
    const observation = el("guide-result-observation");
    if (observation) observation.value = "";
    el("guide-result-confirm-text").textContent = confirmCopy(pending);
    panel.hidden = false;
    resultFeedback("", "");
    (observation || el("btn-guide-result-confirm"))?.focus();
  }

  async function submitResult() {
    if (!pendingResult || recording || !detailActivityId) return;
    recording = true;
    setResultButtonsDisabled(true);
    resultFeedback("Guardando resultado…", "pending");
    const body = pendingResult.markAll
      ? {
          markAll: "completed",
          observation: el("guide-result-observation")?.value || "",
          versions: Object.fromEntries((currentActivity?.reservations || []).map((reservation) => [reservation.itemId, reservation.version]))
        }
      : {
          itemId: pendingResult.itemId,
          opsStatus: pendingResult.opsStatus,
          version: pendingResult.version,
          observation: el("guide-result-observation")?.value || ""
        };
    try {
      const data = await guideFetch(`/api/ops/guide/activities/${encodeURIComponent(detailActivityId)}/results`, {
        method: "PATCH",
        json: body
      });
      pendingResult = null;
      renderActivityDetail(data.activity);
      resultFeedback("Resultado registrado correctamente.", "success");
      loadAgenda();
      window.dispatchEvent(new CustomEvent("ops-reservation-changed"));
    } catch (error) {
      const invalidated = error.status === 403 || error.status === 404;
      resultFeedback(error.message, "error");
      setResultButtonsDisabled(false);
      if (invalidated) {
        el("guide-activity-detail-body").innerHTML =
          `<p class="guide-detail-error">${esc("Esta actividad ya no está disponible en tu agenda. La agenda fue actualizada.")}</p>`;
        loadAgenda();
      } else if (error.status === 409 && detailActivityId) {
        await openActivityDetail(detailActivityId, detailOpener, error.message);
      }
    } finally {
      recording = false;
    }
  }

  function bindResultActions() {
    el("guide-activity-detail-body")?.querySelectorAll("[data-guide-result]").forEach((button) => {
      button.addEventListener("click", () => {
        const reservation = (currentActivity?.reservations || []).find((item) => item.itemId === button.dataset.itemId);
        if (!reservation) return;
        askResultConfirmation({
          itemId: reservation.itemId,
          version: reservation.version,
          opsStatus: button.dataset.guideResult,
          customerName: reservation.customerName || "el pasajero"
        });
      });
    });
    el("guide-activity-detail-body")?.querySelector("[data-guide-result-all]")?.addEventListener("click", () => {
      askResultConfirmation({ markAll: true });
    });
    el("btn-guide-result-cancel")?.addEventListener("click", () => {
      pendingResult = null;
      const panel = el("guide-result-confirm");
      if (panel) panel.hidden = true;
    });
    el("btn-guide-result-confirm")?.addEventListener("click", submitResult);
  }

  async function openActivityDetail(activityId, opener, notice) {
    const dialog = el("guide-activity-detail");
    if (!dialog || !activityId) return;
    detailOpener = opener || document.activeElement;
    detailActivityId = activityId;
    const currentRequest = ++detailRequestId;
    el("guide-activity-detail-title").textContent = "Actividad";
    el("guide-activity-detail-body").innerHTML = '<p class="ops-placeholder">Cargando actividad…</p>';
    if (!dialog.open) dialog.showModal();
    try {
      const data = await guideFetch(`/api/ops/guide/activities/${encodeURIComponent(activityId)}`);
      if (currentRequest !== detailRequestId || !dialog.open) return;
      renderActivityDetail(data.activity);
      if (notice) resultFeedback(notice, "error");
    } catch (error) {
      if (currentRequest !== detailRequestId || !dialog.open) return;
      const invalidated = error.status === 403 || error.status === 404;
      el("guide-activity-detail-body").innerHTML =
        `<p class="guide-detail-error">${esc(invalidated
          ? "Esta actividad ya no está disponible en tu agenda. La agenda fue actualizada."
          : error.message)}</p>`;
      if (invalidated) loadAgenda();
    }
  }

  function closeActivityDetail() {
    const dialog = el("guide-activity-detail");
    detailRequestId += 1;
    detailActivityId = null;
    currentActivity = null;
    pendingResult = null;
    recording = false;
    if (dialog?.open) dialog.close();
  }

  function range() {
    return window.SacramentoOpsSchedule.period(
      el("guide-agenda-date").value || window.SacramentoOpsSchedule.today(),
      mode
    );
  }

  function setAgendaMessage(text, kind = "") {
    const node = el("guide-agenda-message");
    if (!node) return;
    node.dataset.kind = kind;
    node.textContent = text;
  }

  function agendaErrorText(error) {
    const status = Number(error?.status);
    if (status === 401 || status === 403) {
      return error.message && !/^Error \d+$/.test(error.message)
        ? error.message
        : "No autorizado. Iniciá sesión de nuevo o pedí acceso al portal.";
    }
    return error?.message || "No se pudo cargar tu agenda. Intentá de nuevo.";
  }

  function render() {
    const schedule = window.SacramentoOpsSchedule;
    schedule.render(el("guide-agenda-calendar"), items, {
      range: range(),
      mode,
      view,
      showLocation: true,
      showOperational: true,
      onOpenActivity: openActivityDetail
    });
    if (items.length) {
      setAgendaMessage(`${items.length} ${items.length === 1 ? "actividad" : "actividades"}`);
      return;
    }
    setAgendaMessage("No tenés actividades para este período con el estado seleccionado.", "empty");
  }

  function renderLoading() {
    items = [];
    window.SacramentoOpsSchedule.render(el("guide-agenda-calendar"), [], {
      range: range(),
      mode,
      view,
      showLocation: true,
      showOperational: true,
      onOpenActivity: openActivityDetail
    });
    setAgendaMessage("Actualizando tu agenda…", "loading");
  }

  async function loadIdentity() {
    const data = await guideFetch("/api/ops/guide/me");
    const displayName = data.guide?.display_name || data.guide?.displayName ||
      data.user?.fullName || data.user?.displayName || "";
    const firstName = String(displayName).trim().split(/\s+/)[0];
    el("ops-guide-hello").textContent = firstName ? `¡Hola, ${firstName}!` : "¡Hola!";
  }

  let agendaRefreshTimer = null;
  function scheduleAgendaRefresh() {
    if (agendaRefreshTimer) window.clearTimeout(agendaRefreshTimer);
    agendaRefreshTimer = window.setTimeout(() => {
      agendaRefreshTimer = null;
      if (active && !el("view-ops-guide-gate")?.hidden && portalSection !== "availability") loadAgenda();
      if (active && portalSection === "availability") loadAvailability();
    }, 200);
  }

  function resetPortalState() {
    requestId += 1;
    detailRequestId += 1;
    items = [];
    currentActivity = null;
    pendingResult = null;
    recording = false;
    detailActivityId = null;
    if (agendaRefreshTimer) {
      window.clearTimeout(agendaRefreshTimer);
      agendaRefreshTimer = null;
    }
    const dialog = el("guide-activity-detail");
    if (dialog?.open) dialog.close();
  }

  async function loadAgenda(date) {
    if (!active) return;
    const input = el("guide-agenda-date");
    input.value = date || input.value || window.SacramentoOpsSchedule.today();
    const currentRange = range();
    el("guide-agenda-date-label").textContent = `${currentRange.label} · America/Montevideo`;
    renderLoading();
    const currentRequest = ++requestId;
    const params = new URLSearchParams({
      period: "all",
      from: currentRange.from,
      to: currentRange.to
    });
    const status = el("guide-agenda-status").value;
    if (status) params.set("status", status);
    try {
      const data = await guideFetch(`/api/ops/guide/activities?${params}`);
      if (!active || currentRequest !== requestId) return;
      items = data.items || [];
      el("guide-kpi-upcoming").textContent = String(data.summary?.upcoming ?? 0);
      el("guide-kpi-completed").textContent = String(data.summary?.completed ?? 0);
      el("guide-kpi-passengers").textContent = String(data.summary?.upcomingPassengers ?? 0);
      render();
    } catch (error) {
      if (!active || currentRequest !== requestId) return;
      items = [];
      const calendar = el("guide-agenda-calendar");
      if (calendar) calendar.innerHTML = "";
      setAgendaMessage(agendaErrorText(error), "error");
      for (const id of ["guide-kpi-upcoming", "guide-kpi-completed", "guide-kpi-passengers"]) {
        el(id).textContent = "—";
      }
    }
  }

  function setMode(nextMode) {
    if (mode === nextMode) return;
    mode = nextMode;
    syncAgendaPresentation();
    loadAgenda();
  }

  function setView(nextView) {
    view = nextView;
    syncAgendaPresentation();
    render();
  }

  function step(direction) {
    const date = el("guide-agenda-date").value || window.SacramentoOpsSchedule.today();
    loadAgenda(window.SacramentoOpsSchedule.step(date, mode, direction));
  }

  let availabilitySaving = false;

  function toDateInput(value) {
    const instant = Date.parse(value);
    return Number.isFinite(instant) ? new Date(instant - 3 * 60 * 60 * 1000).toISOString().slice(0, 16) : "";
  }

  function fromDateInput(value) {
    const instant = Date.parse(`${value}-03:00`);
    return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
  }

  function availabilityMessage(text, kind) {
    const box = el("guide-availability-message");
    if (!box) return;
    box.textContent = text || "";
    box.dataset.kind = kind || "";
  }

  function conflictMarkup(conflicts) {
    if (!conflicts?.length) return "";
    return `<aside class="avail-conflict"><strong>Hay actividades asignadas en este período.</strong>
      <p>Coordiná con administración. La asignación no se cancela ni se reasigna sola.</p>
      <ul>${conflicts.map((conflict) => `<li>${esc(conflict.activityName)} · ${esc(window.SacramentoOpsAvailability.formatRange(conflict.startsAt, conflict.durationMinutes
        ? new Date(new Date(conflict.startsAt).getTime() + conflict.durationMinutes * 60000).toISOString()
        : conflict.startsAt))}</li>`).join("")}</ul></aside>`;
  }

  function renderExceptions(exceptions) {
    const list = el("guide-exception-list");
    if (!list) return;
    list.innerHTML = (exceptions || []).map((row) => `<article class="guide-exception-card">
      <header><strong>${row.kind === "available" ? "Disponible" : "No disponible"}</strong>
        <span>${esc(window.SacramentoOpsAvailability.formatRange(row.startsAt, row.endsAt))}</span></header>
      ${row.notes ? `<p>${esc(row.notes)}</p>` : ""}
      ${row.actorName || row.updatedAt ? `<p class="avail-empty">${esc([row.actorName, row.updatedAt].filter(Boolean).join(" · "))}</p>` : ""}
      <div>
        <button class="admin-link-btn" data-exception-edit="${esc(row.id)}" type="button">Editar</button>
        <button class="admin-link-btn" data-exception-delete="${esc(row.id)}" type="button">Eliminar</button>
      </div>
    </article>`).join("") || '<p class="avail-empty">No hay excepciones cargadas.</p>';
  }

  function renderAvailability(data) {
    const week = el("guide-usual-week");
    week.innerHTML = conflictMarkup(data.conflicts) + window.SacramentoOpsAvailability.weekHtml(data.usual);
    renderExceptions(data.exceptions);
  }

  function resetExceptionForm() {
    el("guide-exception-id").value = "";
    el("guide-exception-kind").value = "blocked";
    el("guide-exception-start").value = "";
    el("guide-exception-end").value = "";
    el("guide-exception-notes").value = "";
    el("btn-guide-exception-save").textContent = "Guardar excepción";
  }

  async function loadAvailability() {
    if (!active) return;
    availabilityMessage("Actualizando disponibilidad…", "pending");
    try {
      const data = await guideFetch("/api/ops/guide/availability");
      renderAvailability(data);
      availabilityMessage(data.conflicts?.length
        ? "Hay conflictos con actividades asignadas. Administración los verá para resolverlos."
        : "Disponibilidad actualizada.", data.conflicts?.length ? "warn" : "ok");
    } catch (error) {
      availabilityMessage(error.message, "error");
    }
  }

  function setPortalSection(name) {
    portalSection = name;
    el("guide-agenda-panel").hidden = name !== "agenda";
    el("guide-kpi").hidden = name !== "agenda";
    el("guide-availability-panel").hidden = name !== "availability";
    document.querySelectorAll("[data-guide-section]").forEach((button) => {
      if (button.dataset.guideSection === name) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    if (name === "availability") loadAvailability();
    else loadAgenda();
  }

  function bind() {
    document.querySelectorAll("[data-guide-agenda-mode]").forEach((button) => {
      button.addEventListener("click", () => setMode(button.dataset.guideAgendaMode));
    });
    document.querySelectorAll("[data-guide-agenda-view]").forEach((button) => {
      button.addEventListener("click", () => setView(button.dataset.guideAgendaView));
    });
    el("btn-guide-agenda-prev")?.addEventListener("click", () => step(-1));
    el("btn-guide-agenda-next")?.addEventListener("click", () => step(1));
    el("btn-guide-agenda-today")?.addEventListener("click", () => loadAgenda(window.SacramentoOpsSchedule.today()));
    el("guide-agenda-date")?.addEventListener("change", () => loadAgenda(el("guide-agenda-date").value));
    el("guide-agenda-status")?.addEventListener("change", () => loadAgenda());
    el("btn-guide-logout")?.addEventListener("click", () => el("btn-logout")?.click());
    window.SacramentoOpsAvailability.bindWeek(el("guide-usual-week"));
    document.querySelectorAll("[data-guide-section]").forEach((button) => {
      button.addEventListener("click", () => setPortalSection(button.dataset.guideSection));
    });
    el("guide-usual-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (availabilitySaving) return;
      availabilitySaving = true;
      el("btn-guide-usual-save").disabled = true;
      try {
        const week = window.SacramentoOpsAvailability.readWeek(el("guide-usual-week"));
        const data = await guideFetch("/api/ops/guide/availability/usual", { method: "PUT", json: week });
        renderAvailability(data);
        availabilityMessage(data.conflicts?.length
          ? "Horario guardado. Hay actividades asignadas en conflicto; coordiná con administración."
          : "Horario habitual guardado.", data.conflicts?.length ? "warn" : "ok");
        window.dispatchEvent(new CustomEvent("ops-guide-availability-changed"));
      } catch (error) {
        availabilityMessage(error.message, "error");
      } finally {
        availabilitySaving = false;
        el("btn-guide-usual-save").disabled = false;
      }
    });
    el("guide-exception-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (availabilitySaving) return;
      const id = el("guide-exception-id").value;
      const body = {
        kind: el("guide-exception-kind").value,
        startsAt: fromDateInput(el("guide-exception-start").value),
        endsAt: fromDateInput(el("guide-exception-end").value),
        notes: el("guide-exception-notes").value
      };
      if (!body.startsAt || !body.endsAt) {
        availabilityMessage("Completá el inicio y el final del período.", "error");
        return;
      }
      availabilitySaving = true;
      try {
        const path = id
          ? `/api/ops/guide/availability/exceptions/${encodeURIComponent(id)}`
          : "/api/ops/guide/availability/exceptions";
        const data = await guideFetch(path, { method: id ? "PATCH" : "POST", json: body });
        resetExceptionForm();
        renderAvailability(data);
        availabilityMessage(data.conflicts?.length
          ? "Excepción guardada. Coordiná con administración las actividades asignadas en conflicto."
          : "Excepción guardada.", data.conflicts?.length ? "warn" : "ok");
        window.dispatchEvent(new CustomEvent("ops-guide-availability-changed"));
      } catch (error) {
        availabilityMessage(error.message, "error");
      } finally {
        availabilitySaving = false;
      }
    });
    el("btn-guide-exception-cancel")?.addEventListener("click", resetExceptionForm);
    el("guide-exception-list")?.addEventListener("click", async (event) => {
      const edit = event.target.closest("[data-exception-edit]");
      const remove = event.target.closest("[data-exception-delete]");
      if (edit) {
        const card = [...el("guide-exception-list").children][0];
        const data = await guideFetch("/api/ops/guide/availability");
        const row = data.exceptions.find((item) => item.id === edit.dataset.exceptionEdit);
        if (!row) return;
        el("guide-exception-id").value = row.id;
        el("guide-exception-kind").value = row.kind;
        el("guide-exception-start").value = toDateInput(row.startsAt);
        el("guide-exception-end").value = toDateInput(row.endsAt);
        el("guide-exception-notes").value = row.notes || "";
        el("btn-guide-exception-save").textContent = "Actualizar excepción";
        el("guide-exception-start").focus();
        void card;
      }
      if (remove && window.confirm("¿Eliminar esta excepción?")) {
        try {
          const data = await guideFetch(`/api/ops/guide/availability/exceptions/${encodeURIComponent(remove.dataset.exceptionDelete)}`, {
            method: "DELETE"
          });
          renderAvailability(data);
          availabilityMessage("Excepción eliminada.", "ok");
          window.dispatchEvent(new CustomEvent("ops-guide-availability-changed"));
        } catch (error) {
          availabilityMessage(error.message, "error");
        }
      }
    });
    el("guide-activity-detail")?.querySelectorAll("[data-guide-detail-close]").forEach((button) => {
      button.addEventListener("click", closeActivityDetail);
    });
    el("guide-activity-detail")?.addEventListener("close", () => {
      const opener = detailOpener;
      detailOpener = null;
      if (opener?.isConnected) opener.focus();
    });
    el("guide-activity-detail")?.addEventListener("click", (event) => {
      if (event.target === el("guide-activity-detail")) closeActivityDetail();
    });
    window.addEventListener("focus", () => {
      if (active && !el("view-ops-guide-gate")?.hidden) {
        scheduleAgendaRefresh();
        if (el("guide-activity-detail")?.open && detailActivityId) {
          openActivityDetail(detailActivityId, detailOpener);
        }
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && active && !el("view-ops-guide-gate")?.hidden) {
        scheduleAgendaRefresh();
        if (el("guide-activity-detail")?.open && detailActivityId) {
          openActivityDetail(detailActivityId, detailOpener);
        }
      }
    });
    window.addEventListener("ops-notifications-sync", () => {
      if (active && !el("view-ops-guide-gate")?.hidden) scheduleAgendaRefresh();
    });
    window.addEventListener("ops-open-guide-activity", (event) => {
      if (active && event.detail?.activityId) {
        setPortalSection("agenda");
        openActivityDetail(event.detail.activityId, el("ops-notifications-toggle"));
      }
    });
    window.addEventListener("ops-auth-ready", (event) => {
      active = event.detail?.role === "guide";
      document.body.classList.toggle("is-guide-portal", active);
      const title = document.querySelector(".admin-page-title");
      if (title) title.textContent = active ? "Portal de Guías — Sacramento Adventures" : "Admin — Sacramento Adventures";
      if (!active) {
        resetPortalState();
        return;
      }
      el("guide-agenda-date").value = window.SacramentoOpsSchedule.today();
      applyDefaultAgendaPresentation();
      loadIdentity().catch(() => {});
      loadAgenda();
    });
  }

  bind();
})();
