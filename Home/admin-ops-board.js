(function () {
  const TZ = "America/Montevideo";
  const LANG = { es: "Español", en: "Inglés", pt: "Portugués", mixed: "Mixto" };
  const AGENDA_FILTERS = [
    { id: "ops-agenda-responsible", key: "responsibleKey", label: "responsibleFilterLabel", all: "Todos" },
    { id: "ops-agenda-experience", key: "activitySlug", label: "activityName", all: "Todas" },
    { id: "ops-agenda-status", key: "opsStatus", label: "opsStatusLabel", all: "Todos" }
  ];
  const WEEKDAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
  let agendaRequest = 0;
  let dashboardRequest = 0;
  let agendaMode = "week";
  let agendaItems = [];

  function el(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s == null ? "" : String(s);
    return d.innerHTML.replace(/"/g, "&quot;");
  }
  function api() {
    return window.SacramentoOpsAdmin || {};
  }
  async function opsFetch(path) {
    const res = await fetch(`${api().getApiBase()}${path}`, {
      credentials: "include",
      headers: api().apiHeaders()
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }
  function ymdToday() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  }
  function addYmd(ymd, days) {
    const [y, m, d] = String(ymd).split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + Number(days || 0)));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
  }
  function formatLongDate(ymd) {
    const [y, m, d] = String(ymd).split("-").map(Number);
    const label = new Intl.DateTimeFormat("es-UY", {
      timeZone: TZ,
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric"
    }).format(new Date(Date.UTC(y, m - 1, d, 15, 0, 0)));
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  function langLabel(code) {
    return LANG[code] || "Pendiente";
  }
  function timeCell(item) {
    return item.localTime ? esc(item.localTime) : '<span class="ops-time-missing">Sin horario</span>';
  }
  function statusColor(item) {
    const hex = item.opsStatusColor?.hex;
    return /^#[\da-f]{6}$/i.test(hex) ? hex : "#e8f1fa";
  }
  function statusBadge(item) {
    return `<span class="ops-status-pill" style="background:${statusColor(item)}">${esc(item.opsStatusLabel || "")}</span>`;
  }
  function openItem(item) {
    if (!item?.reservationId) return;
    window.SacramentoOpsReservations?.openDetail(item.reservationId, item.itemId);
  }
  function reservationButton(item, label) {
    return `<button type="button" class="admin-link-btn" data-reservation-id="${esc(item.reservationId)}" data-item-id="${esc(item.itemId)}">${esc(label)}</button>`;
  }
  function activityLink(item, { calendar = false } = {}) {
    const reservations = item.reservations || [item];
    if (reservations.length === 1) return reservationButton(reservations[0], item.activityName);
    return `${calendar ? reservationButton(reservations[0], item.activityName) : ""}<details class="ops-board-reservations">
      <summary>${calendar ? "" : `${esc(item.activityName)} `}<span class="ops-board-sub">${calendar ? "" : "· "}${reservations.length} reservas</span></summary>
      <ul>${reservations.map((res) => `<li>${reservationButton(res, res.customerName || res.publicCode)}</li>`).join("")}</ul>
    </details>`;
  }
  function rowHtml(item) {
    const pax = item.passengerCount == null ? "—" : String(item.passengerCount);
    return `<tr class="${item.cancelled ? "is-cancelled" : ""}">
      <td>${timeCell(item)}</td>
      <td>${activityLink(item)}</td>
      <td>${esc(pax)}</td>
      <td>${esc(langLabel(item.language))}</td>
      <td>${esc(item.responsibleLabel || "Sin responsable")}</td>
      <td>${statusBadge(item)}</td>
    </tr>`;
  }
  function bindRows(tbody) {
    tbody.querySelectorAll("button[data-reservation-id]").forEach((button) => {
      button.addEventListener("click", () => openItem(button.dataset));
    });
  }

  async function loadDashboard() {
    const dateEl = el("ops-dashboard-date");
    const todayBody = el("ops-dash-today");
    const tomorrowEl = el("ops-dash-tomorrow");
    if (!todayBody) return;
    const request = ++dashboardRequest;
    todayBody.innerHTML = '<tr><td class="admin-empty" colspan="6">Cargando actividades…</td></tr>';
    try {
      const data = await opsFetch("/api/ops/catalog/board");
      if (request !== dashboardRequest) return;
      if (dateEl) dateEl.textContent = `${formatLongDate(data.today)} · ${TZ.replace("_", " ")}`;
      el("kpi-exp").textContent = String(data.kpis?.experiencesToday ?? 0);
      el("kpi-pax").textContent = String(data.kpis?.passengersToday ?? 0);
      el("kpi-done").textContent = String(data.kpis?.completedToday ?? 0);
      el("kpi-open").textContent = String(data.kpis?.withoutResponsibleToday ?? 0);
      const rows = data.todayItems || [];
      todayBody.innerHTML = rows.length
        ? rows.map(rowHtml).join("")
        : `<tr><td class="admin-empty" colspan="6">No hay actividades para hoy.</td></tr>`;
      bindRows(todayBody);
      const t = data.tomorrow || {};
      const preview = (t.items || []).map(
        (item) =>
          `<li><span>${item.localTime ? esc(item.localTime) : "Sin horario"}</span> ${esc(item.activityName || "—")} · ${esc(
            item.passengerCount == null ? "—" : `${item.passengerCount} pax`
          )} · ${esc(item.responsibleLabel || "Sin responsable")}</li>`
      );
      tomorrowEl.innerHTML = `<h3>Mañana</h3>
        <p class="ops-tomorrow-meta">${esc(formatLongDate(t.date || addYmd(data.today, 1)))} · ${t.experiences || 0} experiencias · ${t.passengers || 0} pasajeros${
          t.withoutResponsible ? ` · ${t.withoutResponsible} sin responsable` : ""
        }</p>
        ${preview.length ? `<ul class="ops-tomorrow-list">${preview.join("")}</ul>` : "<p class=\"ops-placeholder\">Sin actividades cargadas para mañana.</p>"}`;
    } catch (e) {
      if (request !== dashboardRequest) return;
      for (const id of ["kpi-exp", "kpi-pax", "kpi-done", "kpi-open"]) el(id).textContent = "—";
      tomorrowEl.textContent = "";
      todayBody.innerHTML = `<tr><td class="admin-empty" colspan="6">${esc(e.message)}</td></tr>`;
    }
  }

  function mondayOf(ymd) {
    const weekday = new Date(`${ymd}T00:00:00Z`).getUTCDay();
    return addYmd(ymd, -((weekday + 6) % 7));
  }

  function shiftMonth(ymd, step) {
    const [year, month, day] = ymd.split("-").map(Number);
    const last = new Date(Date.UTC(year, month + step, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1 + step, Math.min(day, last))).toISOString().slice(0, 10);
  }

  function agendaPeriod(ymd) {
    if (agendaMode === "month") {
      const from = `${ymd.slice(0, 7)}-01`;
      const to = addYmd(shiftMonth(from, 1), -1);
      const month = new Intl.DateTimeFormat("es-UY", { timeZone: "UTC", month: "long", year: "numeric" })
        .format(new Date(`${from}T00:00:00Z`));
      return { from, to, label: month.charAt(0).toUpperCase() + month.slice(1) };
    }
    if (agendaMode === "week") {
      const from = mondayOf(ymd);
      const to = addYmd(from, 6);
      const label = new Intl.DateTimeFormat("es-UY", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" })
        .formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`));
      return { from, to, label };
    }
    return { from: ymd, to: ymd, label: formatLongDate(ymd) };
  }

  function syncAgendaFilters() {
    for (const { id, key, label, all } of AGENDA_FILTERS) {
      const select = el(id);
      const selected = select.value;
      const options = new Map(agendaItems.filter((item) => item[key] && item[label]).map((item) => [item[key], item[label]]));
      if (selected && !options.has(selected)) options.set(selected, select.selectedOptions[0].textContent);
      const sorted = [...options].sort((a, b) => a[1].localeCompare(b[1], "es"));
      select.replaceChildren(new Option(all, ""), ...sorted.map(([value, name]) => new Option(name, value)));
      select.value = selected;
    }
  }

  function renderCalendar(items, { from, to }) {
    const calendar = el("ops-agenda-calendar");
    const today = ymdToday();
    const byDate = new Map();
    for (const item of items) {
      if (!byDate.has(item.requestedDate)) byDate.set(item.requestedDate, []);
      byDate.get(item.requestedDate).push(item);
    }
    const first = mondayOf(from);
    const last = addYmd(mondayOf(to), 6);
    const weeks = [];
    for (let week = first; week <= last; week = addYmd(week, 7)) {
      const cells = WEEKDAYS.map((_, idx) => {
        const day = addYmd(week, idx);
        const outside = day < from || day > to;
        const isToday = day === today;
        const activities = outside ? [] : byDate.get(day) || [];
        return `<td class="${outside ? "ops-calendar-outside" : isToday ? "ops-calendar-today" : ""}"${outside ? "" : ` data-agenda-day="${day}"`}>
          <time class="ops-calendar-day" datetime="${day}"${isToday ? ' aria-current="date"' : ""}>${Number(day.slice(8))}</time>
          ${activities.length ? `<ul class="ops-calendar-items">${activities.map((item) =>
            `<li class="ops-calendar-item" style="--ops-event-color:${statusColor(item)}">
              <span>${timeCell(item)}</span> ${activityLink(item, { calendar: true })}<small>${esc(item.opsStatusLabel)}</small>
            </li>`).join("")}</ul>` : ""}
        </td>`;
      });
      weeks.push(`<tr>${cells.join("")}</tr>`);
    }
    calendar.innerHTML = `<table aria-labelledby="ops-agenda-date-label" class="ops-calendar">
      <thead><tr>${WEEKDAYS.map((day) => `<th scope="col">${day}</th>`).join("")}</tr></thead>
      <tbody>${weeks.join("")}</tbody>
    </table>`;
    bindRows(calendar);
  }

  function renderAgenda() {
    const items = agendaItems.filter((item) => AGENDA_FILTERS.every(({ id, key }) => !el(id).value || el(id).value === item[key]));
    const message = el("ops-agenda-message");
    const body = el("ops-agenda-body");
    message.textContent = items.length ? `${items.length} ${items.length === 1 ? "actividad" : "actividades"}` :
      "No hay actividades para este período con los filtros seleccionados.";
    if (agendaMode === "day") {
      body.innerHTML = items.map(rowHtml).join("");
      bindRows(body);
    } else {
      renderCalendar(items, agendaPeriod(el("ops-agenda-date").value));
    }
  }

  async function loadAgenda(date) {
    const input = el("ops-agenda-date");
    const ymd = date || input.value || ymdToday();
    input.value = ymd;
    const { from, to, label } = agendaPeriod(ymd);
    el("ops-agenda-date-label").textContent = `${label} · ${TZ}`;
    const singular = { day: "Día", week: "Semana", month: "Mes" }[agendaMode];
    el("btn-agenda-prev").textContent = `${singular} anterior`;
    el("btn-agenda-next").textContent = `${singular} siguiente`;
    el("ops-agenda-daily").hidden = agendaMode !== "day";
    el("ops-agenda-calendar").hidden = agendaMode === "day";
    agendaItems = [];
    el("ops-agenda-body").replaceChildren();
    el("ops-agenda-calendar").replaceChildren();
    if (agendaMode !== "day") renderCalendar([], { from, to });
    const message = el("ops-agenda-message");
    message.textContent = "Cargando actividades…";
    const request = ++agendaRequest;
    try {
      const data = await opsFetch(`/api/ops/catalog/agenda?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      if (request !== agendaRequest) return;
      agendaItems = data.activities || [];
      syncAgendaFilters();
      renderAgenda();
    } catch (e) {
      if (request !== agendaRequest) return;
      message.textContent = e.message;
    }
  }

  function stepAgenda(direction) {
    const date = el("ops-agenda-date").value || ymdToday();
    return loadAgenda(agendaMode === "month" ? shiftMonth(date, direction) :
      addYmd(date, direction * (agendaMode === "week" ? 7 : 1)));
  }

  function bind() {
    document.querySelectorAll('[data-ops-module="dashboard"]').forEach((btn) => {
      btn.addEventListener("click", () => loadDashboard().catch(() => {}));
    });
    document.querySelectorAll('[data-ops-module="agenda"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        if (el("ops-agenda-date") && !el("ops-agenda-date").value) el("ops-agenda-date").value = ymdToday();
        loadAgenda().catch(() => {});
      });
    });
    const modes = document.querySelectorAll("[data-agenda-mode]");
    modes.forEach((button) => {
      button.addEventListener("click", () => {
        if (button.dataset.agendaMode === agendaMode) return;
        agendaMode = button.dataset.agendaMode;
        modes.forEach((choice) => choice.setAttribute("aria-pressed", String(choice === button)));
        loadAgenda();
      });
    });
    AGENDA_FILTERS.forEach(({ id }) => el(id).addEventListener("change", renderAgenda));
    el("btn-agenda-prev")?.addEventListener("click", () => stepAgenda(-1));
    el("btn-agenda-next")?.addEventListener("click", () => stepAgenda(1));
    el("btn-agenda-today")?.addEventListener("click", () => loadAgenda(ymdToday()));
    el("ops-agenda-date")?.addEventListener("change", () => loadAgenda(el("ops-agenda-date").value));
    el("btn-agenda-new")?.addEventListener("click", () => {
      document.querySelector('[data-ops-module="reservations"]').click();
      el("btn-res-new").click();
    });
    window.addEventListener("ops-reservation-changed", () => {
      if (el("view-ops-dashboard") && !el("view-ops-dashboard").hidden) loadDashboard().catch(() => {});
      if (el("view-ops-agenda") && !el("view-ops-agenda").hidden) loadAgenda().catch(() => {});
    });
    window.addEventListener("ops-auth-ready", (ev) => {
      const role = ev.detail?.role;
      el("btn-agenda-new").hidden = !["admin", "operations"].includes(role);
      if (role === "admin" || role === "operations" || role === "finance") {
        loadDashboard();
      } else {
        dashboardRequest += 1;
        agendaRequest += 1;
        agendaItems = [];
        for (const { id } of AGENDA_FILTERS) el(id).value = "";
        syncAgendaFilters();
        for (const id of ["ops-dash-today", "ops-dash-tomorrow", "ops-agenda-body", "ops-agenda-calendar", "ops-agenda-message"]) {
          el(id).textContent = "";
        }
        for (const id of ["kpi-exp", "kpi-pax", "kpi-done", "kpi-open"]) el(id).textContent = "—";
      }
    });
  }

  bind();
})();
