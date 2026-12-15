(function () {
  "use strict";

  const TZ = "America/Montevideo";
  const LANG = { es: "Español", en: "Inglés", pt: "Portugués", mixed: "Mixto" };
  const WEEKDAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
  const WEEKDAY_SHORT = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);

  function today() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date());
  }

  function addDays(ymd, days) {
    const [year, month, day] = String(ymd).split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + Number(days || 0)));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }

  function monday(ymd) {
    const weekday = new Date(`${ymd}T00:00:00Z`).getUTCDay();
    return addDays(ymd, -((weekday + 6) % 7));
  }

  function shiftMonth(ymd, step) {
    const [year, month, day] = String(ymd).split("-").map(Number);
    const last = new Date(Date.UTC(year, month + step, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1 + step, Math.min(day, last))).toISOString().slice(0, 10);
  }

  function longDate(ymd) {
    const label = new Intl.DateTimeFormat("es-UY", {
      timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric"
    }).format(new Date(`${ymd}T00:00:00Z`));
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  function period(ymd, mode) {
    if (mode === "month") {
      const from = `${ymd.slice(0, 7)}-01`;
      const to = addDays(shiftMonth(from, 1), -1);
      const label = new Intl.DateTimeFormat("es-UY", { timeZone: "UTC", month: "long", year: "numeric" })
        .format(new Date(`${from}T00:00:00Z`));
      return { from, to, label: label.charAt(0).toUpperCase() + label.slice(1) };
    }
    if (mode === "week") {
      const from = monday(ymd);
      const to = addDays(from, 6);
      const label = new Intl.DateTimeFormat("es-UY", {
        timeZone: "UTC", day: "numeric", month: "long", year: "numeric"
      }).formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`));
      return { from, to, label };
    }
    return { from: ymd, to: ymd, label: longDate(ymd) };
  }

  function step(ymd, mode, direction) {
    return mode === "month" ? shiftMonth(ymd, direction) : addDays(ymd, direction * (mode === "week" ? 7 : 1));
  }

  function dateOf(item) {
    return item.requestedDate || item.date || "";
  }

  function timeOf(item) {
    return item.localTime || item.time || "";
  }

  function statusColor(item) {
    const hex = item.opsStatusColor?.hex || item.opsStatusColor;
    return /^#[\da-f]{6}$/i.test(hex) ? hex : "#dceaf8";
  }

  function reservationButtons(item, { compact = false, allowActivityOpen = false } = {}) {
    const reservations = item.reservations || (item.reservationId ? [item] : []);
    const main = reservations[0];
    const label = item.activityName || "Experiencia";
    if (!main) {
      return allowActivityOpen && item.id
        ? `<button class="admin-link-btn" data-schedule-activity="${esc(item.id)}" type="button">${esc(label)}</button>`
        : `<strong>${esc(label)}</strong>`;
    }
    const button = (reservation, text) =>
      `<button class="admin-link-btn" data-schedule-reservation="${esc(reservation.reservationId)}" data-schedule-item="${esc(reservation.itemId)}" type="button">${esc(text)}</button>`;
    if (reservations.length === 1) return button(main, label);
    return `${button(main, label)}<details class="ops-board-reservations">
      <summary>${reservations.length} reservas</summary>
      <ul>${reservations.map((reservation) => `<li>${button(reservation, reservation.customerName || reservation.publicCode || "Abrir reserva")}</li>`).join("")}</ul>
    </details>${compact ? "" : ""}`;
  }

  function locationOf(item) {
    if (item.startLocationKind === "meeting") return item.meetingPoint || "Plaza de Armas";
    if (item.startLocationKind === "pickup") return item.pickupPoint || "Lugar de recogida por definir";
    return "";
  }

  function card(item, {
    showDate = false,
    showLocation = false,
    showOperational = false,
    allowActivityOpen = false
  } = {}) {
    const pax = item.passengerCount == null ? "—" : `${item.passengerCount} pax`;
    const channel = item.channelLabel || item.channelName;
    const location = showLocation ? locationOf(item) : "";
    const operational = showOperational ? item.operationalNotes || [] : [];
    return `<article class="ops-schedule-card" style="--ops-event-color:${statusColor(item)}">
      <div class="ops-schedule-card-head">${showDate ? `<time datetime="${esc(dateOf(item))}">${esc(longDate(dateOf(item)))}</time>` : ""}
        <span>${esc(timeOf(item) || "Sin horario")}</span></div>
      ${reservationButtons(item, { compact: true, allowActivityOpen })}
      <div class="ops-schedule-card-meta"><span>${esc(pax)}</span><span>${esc(LANG[item.language] || item.language || "Idioma pendiente")}</span>
        ${channel ? `<span>${esc(channel)}</span>` : ""}</div>
      ${location ? `<p class="ops-schedule-location"><strong>Inicio:</strong> ${esc(location)}</p>` : ""}
      ${operational.map((note) => `<p class="ops-schedule-note">${esc(note)}</p>`).join("")}
      <span class="ops-status-pill" style="background:${statusColor(item)}">${esc(item.opsStatusLabel || item.opsStatus || "")}</span>
    </article>`;
  }

  function renderCalendar(container, items, range, mode, options) {
    const byDate = new Map();
    for (const item of items) {
      const date = dateOf(item);
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(item);
    }
    if (mode === "day") {
      const activities = byDate.get(range.from) || [];
      container.innerHTML = `<div class="ops-schedule-day">${activities.length
        ? activities.map((item) => card(item, { ...options, showDate: true })).join("")
        : '<p class="ops-placeholder">Sin actividades</p>'}</div>`;
      return;
    }
    const weeks = [];
    for (let week = monday(range.from); week <= addDays(monday(range.to), 6); week = addDays(week, 7)) {
      const cells = WEEKDAYS.map((_, index) => {
        const date = addDays(week, index);
        const outside = date < range.from || date > range.to;
        const current = date === today();
        return `<td class="${outside ? "ops-calendar-outside" : current ? "ops-calendar-today" : ""}">
          <time class="ops-calendar-day" datetime="${date}"${current ? ' aria-current="date"' : ""}>${Number(date.slice(8))}</time>
          ${outside ? "" : `<div class="ops-schedule-cell">${(byDate.get(date) || []).map((item) => card(item, options)).join("")}</div>`}
        </td>`;
      }).join("");
      weeks.push(`<tr>${cells}</tr>`);
    }
    container.innerHTML = `<table class="ops-calendar"><thead><tr>${WEEKDAYS.map((day, index) => `<th scope="col"><abbr class="ops-weekday-abbr" title="${esc(day)}">${WEEKDAY_SHORT[index]}</abbr><span class="ops-weekday-full">${esc(day)}</span></th>`).join("")}</tr></thead>
      <tbody>${weeks.join("")}</tbody></table>`;
  }

  function renderBoard(container, items, range, options) {
    const dates = [];
    for (let date = range.from; date <= range.to; date = addDays(date, 1)) dates.push(date);
    const columns = Math.min(dates.length, 7);
    container.innerHTML = `<div class="ops-kanban" style="--ops-kanban-columns:${columns}">${dates.map((date) => {
      const activities = items.filter((item) => dateOf(item) === date);
      return `<section class="ops-kanban-column"><h4><span>${esc(longDate(date))}</span><b aria-label="${activities.length} actividades">${activities.length}</b></h4>
        <div>${activities.map((item) => card(item, options)).join("") || '<p class="ops-placeholder">Sin actividades</p>'}</div></section>`;
    }).join("")}</div>`;
  }

  function render(container, items, {
    range,
    mode,
    view,
    onOpen,
    onOpenActivity,
    showLocation = false,
    showOperational = false
  }) {
    const options = { showLocation, showOperational, allowActivityOpen: typeof onOpenActivity === "function" };
    if (view === "board") renderBoard(container, items, range, options);
    else renderCalendar(container, items, range, mode, options);
    container.querySelectorAll("[data-schedule-reservation]").forEach((button) => {
      button.addEventListener("click", () => onOpen?.(button.dataset.scheduleReservation, button.dataset.scheduleItem, button));
    });
    container.querySelectorAll("[data-schedule-activity]").forEach((button) => {
      button.addEventListener("click", () => onOpenActivity?.(button.dataset.scheduleActivity, button));
    });
  }

  window.SacramentoOpsSchedule = { TZ, LANG, today, addDays, longDate, period, step, render };
})();
