/**
 * Import preview, edits and explicit confirmation.
 */
(function () {
  const ALLOWED = new Set(["admin", "operations"]);
  const MAX_BYTES = 400 * 1024;
  const MAX_TEXT = 20000;
  const JOB_KEY = "sacramento-ops-import-job-id-v2";
  const PRIMARY_FIELDS = [
    "customerName", "experience", "activityDate", "activityTime", "activityEndTime",
    "durationMinutes", "passengerCount", "language", "assignee"
  ];
  let canUse = false;
  let job = null;
  let mappingTimer = 0;
  let source = "csv";
  let editLine = null;
  let committing = false;
  let savingEdit = false;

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

  function dash(value) {
    return value == null || value === "" ? "—" : String(value);
  }

  function scheduleLabel(record = {}) {
    const start = record.activityTime;
    const end = record.activityEndTime;
    if (start && end) return `${start}–${end}`;
    if (start && record.durationMinutes) return `${start} · ${record.durationMinutes} min`;
    return dash(start);
  }

  async function opsFetch(path, options = {}) {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs || 45000;
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      const send = { ...options, signal: controller.signal };
      res = api().fetchOps
        ? await api().fetchOps(path, send)
        : await fetch(`${api().getApiBase ? api().getApiBase() : ""}${path}`, {
          credentials: "include",
          method: options.method || "GET",
          headers: api().apiHeaders
            ? api().apiHeaders(options.json ? { "Content-Type": "application/json" } : {})
            : { "Content-Type": "application/json" },
          body: options.json ? JSON.stringify(options.json) : undefined,
          signal: controller.signal
        });
      if (!api().fetchOps) api().captureCsrfFromResponse?.(res);
    } catch (err) {
      if (err?.name === "AbortError") {
        throw new Error("La operación tardó demasiado. No se confirmó el guardado. Reintentá.");
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(friendlyImportError(data.error || data.reasons?.join(" "), res.status, data));
    return data;
  }

  function friendlyImportError(text, status, data = {}) {
    const message = String(text || "");
    if (/reservations_cancel_consistency|violates check constraint/i.test(message)) {
      return "No se pudo confirmar la importación: una reserva cancelada debe tener fecha de cancelación. No se crearon reservas.";
    }
    if (data.line && message && !/^Fila /.test(message)) {
      const who = [data.customerName, data.activityName, data.guideName].filter(Boolean).join(" — ");
      return `Fila ${data.line}${who ? `: ${who}` : ""}: ${message}`;
    }
    return message || `Error ${status}`;
  }

  function setMessage(text, kind) {
    const box = el("ops-import-message");
    if (!box) return;
    box.textContent = text || "";
    box.dataset.kind = kind || "";
  }

  function readMapping() {
    const mapping = {};
    document.querySelectorAll("[data-import-field]").forEach((select) => {
      mapping[select.getAttribute("data-import-field")] = select.value;
    });
    return mapping;
  }

  function renderMapping(current) {
    const host = el("ops-import-mapping");
    if (!host || !current) return;
    const options = ['<option value="">(sin mapear)</option>']
      .concat((current.headers || []).map((header) => `<option value="${esc(header)}">${esc(header)}</option>`));
    const fields = current.fields || [];
    const primary = fields.filter((field) => PRIMARY_FIELDS.includes(field.key));
    const extra = fields.filter((field) => !PRIMARY_FIELDS.includes(field.key));
    const labels = (list) => list.map((field) => `
      <label>${esc(field.label)}
        <select data-import-field="${esc(field.key)}">${options.join("")}</select>
      </label>`).join("");
    host.innerHTML = `${labels(primary)}
      <details class="ops-import-extra">
        <summary>Datos adicionales</summary>
        <div class="ops-import-mapping-extra">${labels(extra)}</div>
      </details>`;
    host.querySelectorAll("[data-import-field]").forEach((select) => {
      const value = current.mapping?.[select.getAttribute("data-import-field")] || "";
      if ([...select.options].some((opt) => opt.value === value)) select.value = value;
    });
  }

  function statusLabel(status) {
    if (status === "valid") return "Válido";
    if (status === "incomplete") return "Incompleto";
    return "Inválido";
  }

  const BOOKING_LABELS = {
    draft: "Borrador",
    pending_confirmation: "Pendiente de confirmación",
    confirmed: "Confirmada",
    completed: "Realizada",
    cancelled: "Cancelada",
    no_show: "No show",
    pending_review: "En revisión"
  };

  function commercialStatus(record = {}) {
    const booking = BOOKING_LABELS[record.bookingStatus];
    const ops = BOOKING_LABELS[record.opsStatus];
    if (booking && ops && booking !== ops) return `${booking} · operativo: ${ops}`;
    return booking || ops || "Sin estado comercial";
  }

  function languageLabel(code) {
    if (code === "es") return "Español";
    if (code === "en") return "Inglés";
    if (code === "pt") return "Portugués";
    return dash(code);
  }

  function conflictReason(row) {
    const issues = row.responsible?.issues || [];
    if (row.responsible?.source === "conflict" && issues.length) return issues[0];
    if (row.detailLines?.length) {
      const conflict = row.detailLines.find((line) => /conflicto|idioma|habilitado|superpuest|duplicado/i.test(line));
      if (conflict) return conflict;
    }
    return "—";
  }

  function compactBlockers(blockers) {
    const groups = new Map();
    for (const item of blockers) {
      const match = String(item).match(/^Fila (\d+):\s*(.*)$/);
      const line = match ? match[1] : null;
      const text = match ? match[2] : String(item);
      const current = groups.get(text) || [];
      if (line) current.push(line);
      groups.set(text, current);
    }
    return [...groups.entries()].map(([text, lines]) =>
      lines.length ? `${text} (filas ${lines.join(", ")})` : text
    ).join(" ");
  }

  function actionLabel(action) {
    if (action === "include") return "Importar";
    if (action === "omit") return "Omitir";
    if (action === "add_experience") return "Agregar experiencia";
    return "Requiere decisión";
  }

  function cell(record, key) {
    if (key === "experience") return record.activityName || record.experienceRaw || "—";
    return dash(record[key]);
  }

  function responsibleLabel(row) {
    const info = row.responsible || {};
    if (info.source === "explicit" && info.explicit?.name) return `${info.explicit.name} · indicado`;
    if (info.source === "existing_departure" && info.existing?.name) return `${info.existing.name} · de la salida`;
    if (info.source === "suggested" && info.suggested?.name) {
      return `${info.suggested.name} · sugerido${row.decision?.approveSuggested ? " (aprobado)" : ""}`;
    }
    if (info.source === "conflict") {
      return `${info.explicit?.name || info.existing?.name || "Responsables"} · conflicto`;
    }
    if (info.source === "not_required") return "Sin guía (proveedor)";
    if (info.explicit?.name) return `${info.explicit.name} · indicado`;
    return "Pendiente de asignación";
  }

  function renderIndicators(items) {
    if (!items || !items.length) return "—";
    return items.map((item) =>
      `<span class="ops-import-flag" data-flag="${esc(item.key)}">${esc(item.label)}</span>`
    ).join(" ");
  }

  function renderGroups(groups) {
    const host = el("ops-import-groups");
    if (!host) return;
    if (!groups || !groups.length) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    host.hidden = false;
    host.innerHTML = groups.map((group) => {
      const existing = group.existingDeparture
        ? ` Salida existente con ${group.existingDeparture.currentPassengers} pasajeros.`
        : "";
      const decided = job?.rows?.find((row) => row.grouping?.groupId === group.id)?.groupDecision;
      const state = group.blocked ? "No se agrupa." : decided === "approve" ? "Agrupación aprobada." : decided === "reject" ? "Agrupación rechazada." : "Propuesta de agrupación.";
      const actions = group.blocked ? "" : `
        <div class="ops-import-group-actions">
          <button class="admin-btn secondary" type="button" data-group-id="${esc(group.id)}" data-group-decision="approve">Aprobar agrupación</button>
          <button class="admin-btn secondary" type="button" data-group-id="${esc(group.id)}" data-group-decision="reject">Rechazar</button>
        </div>`;
      return `<article class="ops-import-group" data-blocked="${group.blocked ? "true" : "false"}">
        <strong>${esc(state)}</strong>
        ${esc(group.activityName || "Experiencia")} · ${esc(group.activityDate || "")} ${esc(group.activityTime || "")}
        · filas ${esc((group.lines || []).join(", "))}
        · ${esc(group.totalPassengers)} pasajeros en total${esc(existing)}
        ${group.blockedReason ? `<p>${esc(group.blockedReason)}</p>` : ""}
        ${actions}
      </article>`;
    }).join("");
  }

  function optionsHtml(items, value, labelFn, emptyLabel = "(sin definir)") {
    return [`<option value="">${esc(emptyLabel)}</option>`]
      .concat((items || []).map((item) => {
        const val = item.code || item.slug || item.name || item.id;
        const selected = value && (value === val || value === item.name || value === item.id) ? " selected" : "";
        return `<option value="${esc(val)}"${selected}>${esc(labelFn(item))}</option>`;
      })).join("");
  }

  function responsibleOptions(lookups, record) {
    const selected = record.assignee?.id
      ? `${record.assignee.kind}:${record.assignee.id}`
      : "";
    const people = (lookups.guides || []).map((item) => ({ ...item, code: `guide:${item.id}` }));
    return optionsHtml(people, selected, (item) => item.name, "Pendiente de asignación");
  }

  function renderEdit(row) {
    const host = el("ops-import-edit");
    if (!host) return;
    if (!row || job?.committed) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    const record = row.record || {};
    const lookups = job.lookups || {};
    host.hidden = false;
    host.innerHTML = `
      <h3>Editar fila ${row.line}</h3>
      <div class="ops-import-edit-grid">
        <label>Cliente <input data-edit="customerName" value="${esc(record.customerName || "")}"/></label>
        <label class="ops-import-span">Experiencia
          <input data-edit="experience" list="ops-import-experiences" value="${esc(record.experienceRaw || record.activityName || "")}"/>
          <datalist id="ops-import-experiences">${(lookups.catalog || []).map((item) =>
            `<option value="${esc(item.name)}"></option>`
          ).join("")}</datalist>
        </label>
        <label>Fecha de actividad <input data-edit="activityDate" value="${esc(record.activityDate || "")}" placeholder="AAAA-MM-DD"/></label>
        <label>Hora de inicio <input data-edit="activityTime" value="${esc(record.activityTime || "")}" placeholder="HH:MM"/></label>
        <label>Hora de finalización <input data-edit="activityEndTime" value="${esc(record.activityEndTime || "")}" placeholder="HH:MM"/></label>
        <label>Duración (minutos) <input data-edit="durationMinutes" value="${esc(record.durationMinutes ?? "")}" placeholder="minutos de esta reserva"/></label>
        <label>Pasajeros <input data-edit="passengerCount" value="${esc(record.passengerCount ?? "")}"/></label>
        <label>Idioma
          <select data-edit="language">
            <option value="">(sin definir)</option>
            <option value="es"${record.language === "es" ? " selected" : ""}>Español</option>
            <option value="en"${record.language === "en" ? " selected" : ""}>Inglés</option>
            <option value="pt"${record.language === "pt" ? " selected" : ""}>Portugués</option>
          </select>
        </label>
        <label>Modalidad
          <select data-edit="modality">
            <option value="">Según catálogo</option>
            <option value="regular"${record.modalityCsv === "regular" ? " selected" : ""}>Regular</option>
            <option value="private"${record.modalityCsv === "private" ? " selected" : ""}>Privada</option>
          </select>
        </label>
        <label>Canal comercial
          <select data-edit="channel">${optionsHtml(lookups.channels, record.channelCode, (item) => item.name, "Pendiente de identificar")}</select>
        </label>
        <label>Referencia externa <input data-edit="externalRef" value="${esc(record.externalRef || "")}"/></label>
        <label>Guía
          <select data-edit="assigneeId">${responsibleOptions(lookups, record)}</select>
        </label>
      </div>
      <details class="ops-import-extra">
        <summary>Datos adicionales</summary>
        <div class="ops-import-edit-grid">
          <label>Teléfono <input data-edit="phone" value="${esc(record.phone || "")}"/></label>
          <label>Email <input data-edit="email" value="${esc(record.email || "")}"/></label>
          <label>Fecha de compra <input data-edit="purchaseDate" value="${esc(record.purchaseDate || "")}"/></label>
          <label>Estado de reserva <input data-edit="bookingStatus" value="${esc(record.bookingStatus || "")}"/></label>
          <label>Estado operativo <input data-edit="opsStatus" value="${esc(record.opsStatus || "")}"/></label>
          <label>Lugar de recogida o encuentro <input data-edit="meetingPoint" value="${esc(record.meetingPoint || "")}"/></label>
          <label>Observaciones <input data-edit="notes" value="${esc(record.notes || "")}"/></label>
          <label>Importe <input data-edit="amount" value="${esc(record.amount || "")}"/></label>
          <label>Moneda <input data-edit="currency" value="${esc(record.currency || "")}"/></label>
          <label>Comisión <input data-edit="commission" value="${esc(record.commission || "")}"/></label>
          <label>¿Cobrar al pasajero?
            <select data-edit="cashToGuide">
              <option value="">(sin definir)</option>
              <option value="yes"${record.cashToGuide === "yes" ? " selected" : ""}>Sí</option>
              <option value="no"${record.cashToGuide === "no" ? " selected" : ""}>No</option>
              <option value="undecided"${record.cashToGuide === "undecided" ? " selected" : ""}>Indefinido</option>
            </select>
          </label>
          <label>Importe a cobrar <input data-edit="passengerCashDue" value="${esc(record.passengerCashDue || "")}"/></label>
        </div>
      </details>
      <p class="ops-import-edit-status" id="ops-import-edit-status" hidden=""></p>
      <div class="ops-import-group-actions">
        <button class="admin-btn" type="button" id="btn-ops-import-save-edit"${savingEdit ? " disabled" : ""}>${savingEdit ? "Guardando…" : "Guardar y revalidar"}</button>
        <button class="admin-btn secondary" type="button" id="btn-ops-import-close-edit"${savingEdit ? " disabled" : ""}>Cerrar</button>
      </div>`;
    host.setAttribute("aria-busy", savingEdit ? "true" : "false");
    host.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderSummary(current) {
    const host = el("ops-import-summary");
    const wrap = el("ops-import-confirm-wrap");
    if (!host || !wrap) return;
    if (!current || current.committed) {
      host.hidden = true;
      wrap.hidden = true;
      return;
    }
    const s = current.commit?.summary || {};
    const blockers = current.commit?.blockers || [];
    host.hidden = false;
    wrap.hidden = false;
    host.innerHTML = `
      <h3>Resumen antes de confirmar</h3>
      <ul>
        <li>${s.newReservations || 0} reservas comerciales nuevas</li>
        <li>${s.experiences || 0} experiencias incluidas</li>
        <li>${s.newDepartures || 0} salidas nuevas · ${s.existingDepartures || 0} salidas existentes</li>
        <li>${s.passengers || 0} pasajeros</li>
        <li>${s.assigned || 0} responsables asignados · ${s.pendingAssignment || 0} pendientes de asignación</li>
        <li>${s.historical || 0} actividades históricas</li>
        <li>${s.omitted || 0} registros omitidos</li>
        <li>${s.pendingConflicts || 0} conflictos pendientes</li>
      </ul>
      ${blockers.length ? `<p class="ops-import-message" data-kind="error">${esc(compactBlockers(blockers))}</p>` : ""}`;
    const btn = el("btn-ops-import-commit");
    if (btn) btn.disabled = committing || !current.commit?.canCommit;
  }

  function renderResult(current) {
    const host = el("ops-import-result");
    if (!host) return;
    if (!current?.committed) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    const codes = current.result?.publicCodes || [];
    const ids = current.result?.reservationIds || [];
    host.hidden = false;
    host.innerHTML = `
      <h3>Importación confirmada</h3>
      <p>${esc(current.counts?.reservations || codes.length)} reservas creadas. La información personal temporal fue eliminada.</p>
      <ul>${codes.map((code, index) =>
        `<li><button class="admin-btn secondary" type="button" data-open-reservation="${esc(ids[index] || "")}">${esc(code)}</button></li>`
      ).join("")}</ul>`;
  }

  function renderPreview(current) {
    const counts = el("ops-import-counts");
    const wrap = el("ops-import-preview-wrap");
    const body = el("ops-import-preview-body");
    const toolbar = el("ops-import-toolbar");
    if (!counts || !wrap || !body) return;
    const c = current?.counts || { valid: 0, incomplete: 0, invalid: 0, total: 0 };
    const committed = Boolean(current?.committed);
    counts.hidden = !current;
    if (toolbar) toolbar.hidden = !current || committed;
    if (current && !committed) {
      counts.innerHTML = `
        <span data-kind="valid">${c.valid || 0} válidos</span>
        <span data-kind="new">${c.new || 0} nuevos</span>
        <span data-kind="exact">${c.exactDuplicates || 0} duplicados exactos</span>
        <span data-kind="possible">${c.possibleDuplicates || 0} posibles duplicados</span>
        <span data-kind="diff">${c.existingWithDifferences || 0} con diferencias</span>
        <span data-kind="group">${c.groupingProposals || 0} agrupaciones</span>
        <span data-kind="explicit">${c.explicitResponsibles || 0} responsables indicados</span>
        <span data-kind="suggested">${c.suggestedResponsibles || 0} sugeridos</span>
        <span data-kind="conflict">${c.conflicts || 0} conflictos</span>
        <span data-kind="review">${c.pendingReview || 0} a revisar</span>
        <span data-kind="incomplete">${c.incomplete || 0} incompletos</span>
        <span data-kind="invalid">${c.invalid || 0} inválidos</span>
        <span>${c.total || 0} en total</span>`;
    } else if (current) {
      counts.innerHTML = `<span data-kind="valid">${current.counts?.reservations || 0} reservas importadas</span>`;
    }
    renderGroups(committed ? null : current?.groups);
    renderAliases(committed ? null : current);
    renderSummary(current);
    renderResult(current);
    wrap.hidden = !current || committed;
    body.replaceChildren();
    if (committed) {
      renderEdit(null);
      return;
    }
    (current?.rows || []).forEach((row) => {
      const tr = document.createElement("tr");
      if (row.pendingReview) tr.dataset.review = "true";
      const included = row.decision?.action === "include" || row.decision?.action === "add_experience";
      const activityName = row.record?.experienceRaw || row.record?.activityName || "—";
      tr.innerHTML = `
        <td>
          <label class="ops-import-check">
            <input type="checkbox" data-import-line="${row.line}" ${included ? "checked" : ""}/>
            <span>${esc(cell(row.record, "customerName"))}</span>
          </label>
          ${row.duplicate?.kind === "possible_duplicate" || row.duplicate?.kind === "existing_with_differences" || row.duplicate?.relatedKind === "additional_experience"
            ? `<select data-decision-line="${row.line}">
                <option value="undecided"${row.decision?.action === "undecided" ? " selected" : ""}>Decidir</option>
                <option value="omit"${row.decision?.action === "omit" ? " selected" : ""}>Omitir</option>
                <option value="include"${row.decision?.action === "include" ? " selected" : ""}>Importar igual</option>
                ${row.duplicate?.existingReservationId && row.duplicate?.relatedKind === "additional_experience"
                  ? `<option value="add_experience"${row.decision?.action === "add_experience" ? " selected" : ""}>Agregar experiencia</option>`
                  : ""}
              </select>` : ""}
        </td>
        <td>${esc(activityName)}</td>
        <td>${esc(dash(row.record.activityDate))}</td>
        <td>${esc(scheduleLabel(row.record))}</td>
        <td>${esc(dash(row.record.passengerCount))}</td>
        <td>${esc(languageLabel(row.record.language))}</td>
        <td>${esc(responsibleLabel(row))}</td>
        <td>
          <span class="ops-import-status" data-status="${esc(row.status)}">${esc(`Validación: ${statusLabel(row.status)}`)}</span>
          <small class="ops-import-booking">${esc(commercialStatus(row.record))}</small>
        </td>
        <td class="ops-import-reason">${esc(conflictReason(row))}</td>
        <td><button class="admin-btn secondary" type="button" data-edit-line="${row.line}">Editar</button></td>`;
      body.appendChild(tr);
    });
    if (savingEdit) return;
    if (editLine) {
      const row = (current?.rows || []).find((item) => Number(item.line) === Number(editLine));
      renderEdit(row);
    } else {
      renderEdit(null);
    }
  }

  function showWorkspace(on) {
    if (el("ops-import-workspace")) el("ops-import-workspace").hidden = !on;
    if (el("btn-ops-import-discard")) el("btn-ops-import-discard").hidden = !on || job?.committed;
    const mapping = el("ops-import-mapping-block");
    if (mapping) mapping.hidden = !on || source === "text" || job?.sourceKind === "text" || job?.committed;
  }

  function setSource(next) {
    source = next === "text" ? "text" : "csv";
    document.querySelectorAll("[data-import-source]").forEach((btn) => {
      const on = btn.getAttribute("data-import-source") === source;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (el("ops-import-file-label")) el("ops-import-file-label").hidden = source !== "csv";
    if (el("ops-import-text-label")) el("ops-import-text-label").hidden = source !== "text";
    if (el("btn-ops-import-upload")) {
      el("btn-ops-import-upload").textContent = source === "text" ? "Interpretar texto" : "Cargar CSV";
    }
  }

  function rememberJob(id) {
    try {
      if (id) sessionStorage.setItem(JOB_KEY, id);
      else sessionStorage.removeItem(JOB_KEY);
    } catch {
      /* ignore */
    }
  }

  function renderAliases(current) {
    const host = el("ops-import-aliases");
    if (!host) return;
    if (!current || current.committed) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    const unmatchedPeople = [];
    const seenPeople = new Set();
    (current.rows || []).forEach((row) => {
      const name = row.responsible?.unmatchedName || (row.record?.assignee?.unmatched ? row.record.assignee.name : "");
      if (name && !seenPeople.has(name)) {
        seenPeople.add(name);
        unmatchedPeople.push(name);
      }
    });
    if (!unmatchedPeople.length) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    const lookups = current.lookups || {};
    host.hidden = false;
    host.innerHTML = `
      <h3>Equivalencias de guías</h3>
      <p>Opcional. Las actividades se importan con el nombre del archivo.</p>
      ${unmatchedPeople.map((name) => `
        <label>${esc(name)}
          <select data-alias-assignee="${esc(name)}">${responsibleOptions(lookups, {})}</select>
        </label>`).join("")}
      <button class="admin-btn secondary" type="button" id="btn-ops-import-apply-aliases">Aplicar equivalencias</button>`;
  }

  function resetLocal(forget = false) {
    job = null;
    editLine = null;
    committing = false;
    savingEdit = false;
    if (forget) rememberJob("");
    if (el("ops-import-file")) el("ops-import-file").value = "";
    if (el("ops-import-text")) el("ops-import-text").value = "";
    if (el("ops-import-mapping")) el("ops-import-mapping").innerHTML = "";
    renderPreview(null);
    renderGroups(null);
    renderEdit(null);
    showWorkspace(false);
  }

  async function loadChannels() {
    const select = el("ops-import-channel");
    if (!select) return;
    const data = await opsFetch("/api/ops/catalog/channels");
    const current = select.value;
    select.innerHTML = '<option value="">Pendiente de identificar</option>';
    (data.items || []).forEach((channel) => {
      const opt = document.createElement("option");
      opt.value = channel.code;
      opt.textContent = channel.name;
      select.appendChild(opt);
    });
    if (current) select.value = current;
  }

  async function applyJob(next, options = {}) {
    job = next;
    rememberJob(next?.id);
    source = next.sourceKind === "text" ? "text" : "csv";
    setSource(source);
    showWorkspace(true);
    if (!next.committed && !options.silent) renderMapping(next);
    renderPreview(next);
    if (options.silent) return;
    if (next.committed) {
      setMessage("Importación confirmada. No quedó información personal en el trabajo de importación.", "ok");
      return;
    }
    const unmapped = (next.unmappedHeaders || []).join(", ");
    const elapsed = next.timings?.totalMs || next.timings?.previewMs;
    const timing = elapsed != null ? ` Carga ${elapsed} ms.` : "";
    setMessage(
      next.sourceKind === "text"
        ? `Vista previa lista. Revisá, editá y confirmá para crear reservas.${timing}`
        : unmapped
          ? `Vista previa lista. Columnas sin mapear: ${unmapped}.${timing}`
          : `Vista previa lista. Revisá, editá y confirmá para crear reservas.${timing}`,
      "ok"
    );
  }

  async function patch(body, options = {}) {
    if (!job?.id || job.committed) return;
    const data = await opsFetch(`/api/ops/imports/${encodeURIComponent(job.id)}`, {
      method: "PATCH",
      json: body
    });
    if (!data?.ok || !data.job) throw new Error("El servidor no confirmó los cambios.");
    await applyJob(data.job, options);
    return data.job;
  }

  async function uploadCsv() {
    const channel = el("ops-import-channel")?.value || "";
    if (source === "text") {
      const text = el("ops-import-text")?.value || "";
      if (!text.trim()) {
        setMessage("Pegá el texto de la confirmación.", "error");
        return;
      }
      if (text.length > MAX_TEXT) {
        setMessage("El texto supera el máximo de 20.000 caracteres.", "error");
        return;
      }
      setMessage("Interpretando texto…");
      const data = await opsFetch("/api/ops/imports", {
        method: "POST",
        json: { sourceKind: "text", channelCode: channel, text }
      });
      await applyJob(data.job);
      return;
    }
    const file = el("ops-import-file")?.files?.[0];
    if (!file) {
      setMessage("Elegí un archivo CSV.", "error");
      return;
    }
    if (file.size > MAX_BYTES) {
      setMessage("El archivo supera el tamaño máximo de 400 KB.", "error");
      return;
    }
    if (!/\.csv$/i.test(file.name) && file.type && !/csv|text\/plain/.test(file.type)) {
      setMessage("El archivo debe ser CSV.", "error");
      return;
    }
    setMessage("Interpretando archivo…");
    const csvText = await file.text();
    const data = await opsFetch("/api/ops/imports", {
      method: "POST",
      json: { sourceKind: "csv", channelCode: channel, filename: file.name, csvText }
    });
    await applyJob(data.job);
  }

  async function remap() {
    if (!job?.id || job.sourceKind === "text" || job.committed) return;
    await patch({ mapping: readMapping() });
  }

  async function discard() {
    if (job?.id && !job.committed) {
      await opsFetch(`/api/ops/imports/${encodeURIComponent(job.id)}`, { method: "DELETE" });
    }
    resetLocal(true);
    setMessage("Importación descartada. No se modificaron reservas.", "ok");
  }

  function collectEditFields() {
    const patch = {};
    document.querySelectorAll("#ops-import-edit [data-edit]").forEach((input) => {
      patch[input.getAttribute("data-edit")] = input.value;
    });
    return patch;
  }

  function baselineEditFields(row) {
    const record = row?.record || {};
    const assignee = record.assignee;
    return {
      customerName: record.customerName || "",
      experience: record.experienceRaw || record.activityName || "",
      activityDate: record.activityDate || "",
      activityTime: record.activityTime || "",
      activityEndTime: record.activityEndTime || "",
      durationMinutes: record.durationMinutes == null ? "" : String(record.durationMinutes),
      passengerCount: record.passengerCount == null ? "" : String(record.passengerCount),
      language: record.language || "",
      modality: record.modalityCsv || "",
      channel: record.channelCode || "",
      externalRef: record.externalRef || "",
      assigneeId: assignee?.id ? `${assignee.kind}:${assignee.id}` : "",
      phone: record.phone || "",
      email: record.email || "",
      purchaseDate: record.purchaseDate || "",
      bookingStatus: record.bookingStatus || "",
      opsStatus: record.opsStatus || "",
      meetingPoint: record.meetingPoint || "",
      notes: record.notes || "",
      amount: record.amount || "",
      currency: record.currency || "",
      commission: record.commission || "",
      cashToGuide: record.cashToGuide || "",
      passengerCashDue: record.passengerCashDue || ""
    };
  }

  function editFieldsUnchanged(row, fields) {
    const baseline = baselineEditFields(row);
    return Object.keys(baseline).every((key) => String(fields[key] ?? "") === String(baseline[key] ?? ""));
  }

  function readEditPatch(row) {
    const patch = collectEditFields();
    const original = row?.record?.experienceRaw || row?.record?.activityName || "";
    const catalog = job?.lookups?.catalog || [];
    if (patch.experience && catalog.some((item) => item.slug === patch.experience)) {
      patch.experience = original || catalog.find((item) => item.slug === patch.experience)?.name || patch.experience;
    }
    if (patch.assigneeId) {
      patch.assignee = "";
    }
    return patch;
  }

  function setEditBusy(on, message) {
    const btn = el("btn-ops-import-save-edit");
    const close = el("btn-ops-import-close-edit");
    const status = el("ops-import-edit-status");
    const host = el("ops-import-edit");
    if (host) host.setAttribute("aria-busy", on ? "true" : "false");
    if (btn) {
      btn.disabled = on;
      btn.textContent = on ? "Guardando…" : (btn.dataset.label || "Guardar y revalidar");
    }
    if (close) close.disabled = on;
    if (status && message) {
      status.hidden = false;
      status.textContent = message;
      status.dataset.kind = on ? "" : status.dataset.kind;
    }
  }

  async function saveEdit() {
    if (!editLine || savingEdit) return;
    const status = el("ops-import-edit-status");
    const line = editLine;
    const row = (job?.rows || []).find((item) => Number(item.line) === Number(line));
    const fields = collectEditFields();
    if (!row) {
      setMessage("No se encontró la fila para editar.", "error");
      return;
    }
    if (editFieldsUnchanged(row, fields)) {
      editLine = null;
      renderEdit(null);
      setMessage("No se realizaron cambios.", "ok");
      return;
    }
    const body = { overrides: { [line]: readEditPatch(row) } };
    savingEdit = true;
    setEditBusy(true, "Guardando y revalidando…");
    setMessage("Guardando y revalidando…");
    try {
      const data = await opsFetch(`/api/ops/imports/${encodeURIComponent(job.id)}`, {
        method: "PATCH",
        json: body,
        timeoutMs: 15000
      });
      if (!data?.ok || !data.job) throw new Error("El servidor no confirmó el guardado.");
      editLine = null;
      savingEdit = false;
      await applyJob(data.job, { silent: true });
      renderEdit(null);
      setMessage("Cambios guardados correctamente.", "ok");
    } catch (err) {
      const text = err.message || "No se pudo guardar. Reintentá sin perder los cambios.";
      if (status) {
        status.hidden = false;
        status.textContent = text;
        status.dataset.kind = "error";
      }
      setMessage(text, "error");
    } finally {
      savingEdit = false;
      if (editLine && el("ops-import-edit") && !el("ops-import-edit").hidden) {
        setEditBusy(false);
        const close = el("btn-ops-import-close-edit");
        if (close) close.disabled = false;
      }
    }
  }

  async function applyAliases() {
    const assignees = {};
    document.querySelectorAll("[data-alias-assignee]").forEach((select) => {
      if (select.value) assignees[select.getAttribute("data-alias-assignee")] = select.value;
    });
    if (!Object.keys(assignees).length) {
      setMessage("Elegí al menos un guía.", "error");
      return;
    }
    const btn = el("btn-ops-import-apply-aliases");
    if (btn) {
      btn.disabled = true;
      btn.dataset.label = btn.textContent;
      btn.textContent = "Aplicando…";
    }
    setMessage("Aplicando equivalencias…");
    try {
      await patch({ aliases: { assignees } }, { silent: true });
      setMessage("Equivalencias aplicadas correctamente.", "ok");
    } catch (err) {
      setMessage(err.message, "error");
      if (btn) {
        btn.disabled = false;
        btn.textContent = btn.dataset.label || "Aplicar equivalencias";
      }
    }
  }

  async function restoreJob() {
    let id = "";
    try {
      id = sessionStorage.getItem(JOB_KEY) || "";
    } catch {
      id = "";
    }
    if (!id) return;
    try {
      const data = await opsFetch(`/api/ops/imports/${encodeURIComponent(id)}`);
      if (data?.job && !data.job.committed && !data.job.discarded) await applyJob(data.job);
      else rememberJob("");
    } catch {
      rememberJob("");
    }
  }

  async function selectValid() {
    if (!job?.rows) return;
    const decisions = {};
    job.rows.forEach((row) => {
      if (row.status === "invalid" || row.duplicate?.kind === "exact_duplicate") {
        decisions[row.line] = { action: "omit" };
        return;
      }
      if (row.duplicate?.kind === "possible_duplicate" || row.duplicate?.kind === "existing_with_differences") return;
      if (row.status === "incomplete" && !row.record.activityId) {
        decisions[row.line] = { action: "omit" };
        return;
      }
      decisions[row.line] = { action: "include", approveSuggested: row.decision?.approveSuggested === true };
    });
    await patch({ decisions, replaceDecisions: false });
  }

  async function omitChecked() {
    const decisions = {};
    document.querySelectorAll("[data-import-line]:checked").forEach((input) => {
      decisions[input.getAttribute("data-import-line")] = { action: "omit" };
    });
    if (!Object.keys(decisions).length) return;
    await patch({ decisions });
  }

  async function approveSuggested() {
    const decisions = {};
    (job?.rows || []).forEach((row) => {
      if (row.responsible?.source === "suggested" && row.responsible.suggested?.id) {
        decisions[row.line] = { action: row.decision?.action || "include", approveSuggested: true };
      }
    });
    if (!Object.keys(decisions).length) {
      setMessage("No hay responsables sugeridos para aprobar.");
      return;
    }
    await patch({ decisions });
  }

  async function commit() {
    if (!job?.id || committing || job.committed) return;
    if (!job.commit?.canCommit) {
      setMessage(job.commit?.blockers?.[0] || "Hay registros pendientes de revisión.", "error");
      return;
    }
    if (!window.confirm("¿Confirmás la importación? Se crearán las reservas seleccionadas.")) return;
    committing = true;
    const btn = el("btn-ops-import-commit");
    if (btn) btn.disabled = true;
    setMessage("Confirmando importación…");
    try {
      const data = await opsFetch(`/api/ops/imports/${encodeURIComponent(job.id)}/commit`, {
        method: "POST",
        json: { fingerprint: job.fingerprint }
      });
      await applyJob(data.job);
    } catch (err) {
      committing = false;
      if (btn) btn.disabled = false;
      setMessage(err.message, "error");
    }
  }

  function openReservation(id) {
    if (!id) return;
    document.querySelector('[data-ops-module="reservations"]')?.click();
    if (window.SacramentoOpsReservations?.openDetail) {
      window.SacramentoOpsReservations.openDetail(id);
    }
  }

  function bind() {
    el("btn-ops-import-new")?.addEventListener("click", () => {
      if (!canUse) return;
      resetLocal();
      setMessage("Elegí el origen (CSV o texto). El canal puede quedar pendiente de identificar.");
      el("ops-import-channel")?.focus();
    });
    document.querySelectorAll("[data-import-source]").forEach((btn) => {
      btn.addEventListener("click", () => setSource(btn.getAttribute("data-import-source")));
    });
    el("btn-ops-import-upload")?.addEventListener("click", () => {
      uploadCsv().catch((err) => setMessage(err.message, "error"));
    });
    el("btn-ops-import-discard")?.addEventListener("click", () => {
      discard().catch((err) => setMessage(err.message, "error"));
    });
    el("btn-ops-import-select-valid")?.addEventListener("click", () => {
      selectValid().catch((err) => setMessage(err.message, "error"));
    });
    el("btn-ops-import-omit-selected")?.addEventListener("click", () => {
      omitChecked().catch((err) => setMessage(err.message, "error"));
    });
    el("btn-ops-import-approve-suggested")?.addEventListener("click", () => {
      approveSuggested().catch((err) => setMessage(err.message, "error"));
    });
    el("btn-ops-import-commit")?.addEventListener("click", () => {
      commit().catch((err) => setMessage(err.message, "error"));
    });
    el("ops-import-mapping")?.addEventListener("change", () => {
      window.clearTimeout(mappingTimer);
      mappingTimer = window.setTimeout(() => {
        remap().catch((err) => setMessage(err.message, "error"));
      }, 200);
    });
    el("ops-import-groups")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-group-decision]");
      if (!btn) return;
      patch({
        groupDecisions: { [btn.getAttribute("data-group-id")]: btn.getAttribute("data-group-decision") }
      }).catch((err) => setMessage(err.message, "error"));
    });
    el("ops-import-preview-wrap")?.addEventListener("click", (ev) => {
      const edit = ev.target.closest("[data-edit-line]");
      if (!edit) return;
      ev.preventDefault();
      editLine = Number(edit.getAttribute("data-edit-line"));
      const row = (job?.rows || []).find((item) => Number(item.line) === editLine);
      renderEdit(row);
      if (!row) setMessage("No se encontró la fila para editar.", "error");
    });
    el("ops-import-preview-body")?.addEventListener("change", (ev) => {
      const check = ev.target.closest("[data-import-line]");
      const decision = ev.target.closest("[data-decision-line]");
      if (check && check.matches("input[type=checkbox]")) {
        const line = check.getAttribute("data-import-line");
        patch({
          decisions: { [line]: { action: check.checked ? "include" : "omit" } }
        }).catch((err) => setMessage(err.message, "error"));
      }
      if (decision) {
        patch({
          decisions: { [decision.getAttribute("data-decision-line")]: { action: decision.value } }
        }).catch((err) => setMessage(err.message, "error"));
      }
    });
    el("ops-import-aliases")?.addEventListener("click", (ev) => {
      if (ev.target.id === "btn-ops-import-apply-aliases") {
        applyAliases().catch((err) => setMessage(err.message, "error"));
      }
    });
    el("ops-import-edit")?.addEventListener("click", (ev) => {
      if (ev.target.id === "btn-ops-import-save-edit") saveEdit().catch((err) => setMessage(err.message, "error"));
      if (ev.target.id === "btn-ops-import-close-edit") {
        editLine = null;
        renderEdit(null);
      }
    });
    el("ops-import-result")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-open-reservation]");
      if (btn) openReservation(btn.getAttribute("data-open-reservation"));
    });
    document.querySelectorAll('[data-ops-module="imports"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!canUse) return;
        loadChannels().catch((err) => setMessage(err.message, "error"));
        if (!job) restoreJob().catch((err) => setMessage(err.message, "error"));
      });
    });
  }

  bind();
  window.addEventListener("ops-auth-ready", (ev) => {
    canUse = ALLOWED.has(ev.detail?.role);
    if (el("ops-import-access")) el("ops-import-access").hidden = canUse;
    if (el("ops-import-content")) el("ops-import-content").hidden = !canUse;
    resetLocal(false);
    setSource("csv");
    setMessage(canUse ? "" : "Solo Administrador y Operaciones pueden importar reservas.");
    if (canUse) restoreJob().catch(() => {});
  });
})();
