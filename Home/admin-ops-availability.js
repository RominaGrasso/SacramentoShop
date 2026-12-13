(function () {
  "use strict";

  const DAYS = [
    ["1", "Lunes"],
    ["2", "Martes"],
    ["3", "Miércoles"],
    ["4", "Jueves"],
    ["5", "Viernes"],
    ["6", "Sábado"],
    ["7", "Domingo"]
  ];

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function slotsOf(usual, day) {
    return (usual?.week && usual.week[day]) || [];
  }

  function weekHtml(usual, { name = "week" } = {}) {
    const configured = Boolean(usual?.configured);
    return `<div class="avail-week" data-avail-week>
      <p class="avail-status">${configured
        ? "Disponibilidad habitual confirmada · America/Montevideo · 24 h"
        : "Disponibilidad no configurada. No se asume que estés disponible todo el día."}</p>
      ${DAYS.map(([id, label]) => {
        const slots = slotsOf(usual, id);
        const available = configured && slots.length > 0;
        return `<section class="avail-day" data-day="${id}">
          <header>
            <label><input data-avail-open type="checkbox"${available ? " checked" : ""}/> ${esc(label)}</label>
            <button class="admin-link-btn" data-avail-add type="button">Agregar intervalo</button>
          </header>
          <div data-avail-slots>${available ? slots.map(slotRow).join("") : '<p class="avail-empty">No disponible</p>'}</div>
        </section>`;
      }).join("")}
    </div>`;
  }

  function slotRow(slot = {}) {
    return `<div class="avail-slot" data-avail-slot>
      <label>Desde <input data-avail-start step="60" type="time" value="${esc(slot.start || "")}"/></label>
      <label>Hasta <input data-avail-end step="60" type="time" value="${esc(slot.end || "")}"/></label>
      <button class="admin-link-btn" data-avail-remove type="button">Quitar</button>
    </div>`;
  }

  function bindWeek(root) {
    if (!root) return;
    root.addEventListener("click", (event) => {
      const add = event.target.closest("[data-avail-add]");
      const remove = event.target.closest("[data-avail-remove]");
      if (add) {
        const day = add.closest("[data-day]");
        const slots = day.querySelector("[data-avail-slots]");
        if (slots.querySelector(".avail-empty")) slots.replaceChildren();
        slots.insertAdjacentHTML("beforeend", slotRow({ start: "09:00", end: "18:00" }));
        day.querySelector("[data-avail-open]").checked = true;
      }
      if (remove) {
        const day = remove.closest("[data-day]");
        remove.closest("[data-avail-slot]").remove();
        if (!day.querySelector("[data-avail-slot]")) {
          day.querySelector("[data-avail-open]").checked = false;
          day.querySelector("[data-avail-slots]").innerHTML = '<p class="avail-empty">No disponible</p>';
        }
      }
    });
    root.addEventListener("change", (event) => {
      const toggle = event.target.closest("[data-avail-open]");
      if (!toggle) return;
      const day = toggle.closest("[data-day]");
      const slots = day.querySelector("[data-avail-slots]");
      if (toggle.checked && !day.querySelector("[data-avail-slot]")) {
        slots.innerHTML = slotRow({ start: "09:00", end: "18:00" });
      }
      if (!toggle.checked) slots.innerHTML = '<p class="avail-empty">No disponible</p>';
    });
  }

  function readWeek(root) {
    const week = {};
    root.querySelectorAll("[data-day]").forEach((day) => {
      const open = day.querySelector("[data-avail-open]")?.checked;
      week[day.dataset.day] = open
        ? [...day.querySelectorAll("[data-avail-slot]")].map((slot) => ({
          start: slot.querySelector("[data-avail-start]").value,
          end: slot.querySelector("[data-avail-end]").value
        }))
        : [];
    });
    return { configured: true, week };
  }

  function formatRange(start, end) {
    const fmt = new Intl.DateTimeFormat("es-UY", {
      timeZone: "America/Montevideo",
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
    return `${fmt.format(new Date(start))} – ${fmt.format(new Date(end))}`;
  }

  window.SacramentoOpsAvailability = { DAYS, weekHtml, bindWeek, readWeek, formatRange };
})();
