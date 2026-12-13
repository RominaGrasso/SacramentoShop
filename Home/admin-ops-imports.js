/**
 * Import preview, edits and explicit confirmation.
 */
(function () {
  const ALLOWED = new Set(["admin", "operations"]);
  const MAX_BYTES = 400 * 1024;
  const MAX_TEXT = 20000;
  let canUse = false;
  let job = null;
  let mappingTimer = 0;
  let source = "csv";
  let editLine = null;
  let committing = false;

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

  async function opsFetch(path, options = {}) {
    const headers = api().apiHeaders
      ? api().apiHeaders(options.json ? { "Content-Type": "application/json" } : {})
      : { "Content-Type": "application/json" };
    const res = await fetch(`${api().getApiBase ? api().getApiBase() : ""}${path}`, {
      credentials: "include",
      method: options.method || "GET",
      headers,
      body: options.json ? JSON.stringify(options.json) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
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
    host.innerHTML = (current.fields || []).map((field) => `
      <label>${esc(field.label)}
        <select data-import-field="${esc(field.key)}">${options.join("")}</select>
      </label>`).join("");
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
        <label>Email <input data-edit="email" value="${esc(record.email || "")}"/></label>
        <label>Teléfono <input data-edit="phone" value="${esc(record.phone || "")}"/></label>
        <label>Canal
          <select data-edit="channel">${optionsHtml(lookups.channels, record.channelCode, (item) => item.name, "Pendiente de identificar")}</select>
        </label>
        <label>Referencia externa <input data-edit="externalRef" value="${esc(record.externalRef || "")}"/></label>
        <label>Experiencia
          <select data-edit="experience">${optionsHtml(lookups.catalog, record.activitySlug || record.experienceRaw, (item) => item.name)}</select>
        </label>
        <label>Fecha <input data-edit="activityDate" value="${esc(record.activityDate || "")}" placeholder="AAAA-MM-DD"/></label>
        <label>Horario <input data-edit="activityTime" value="${esc(record.activityTime || "")}" placeholder="HH:MM"/></label>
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
        <label>Estado de reserva <input data-edit="bookingStatus" value="${esc(record.bookingStatus || "")}"/></label>
        <label>Estado operativo <input data-edit="opsStatus" value="${esc(record.opsStatus || "")}"/></label>
        <label>Guía o proveedor <input data-edit="assignee" value="${esc(record.assignee?.name || "")}"/></label>
        <label>Lugar de recogida o encuentro <input data-edit="meetingPoint" value="${esc(record.meetingPoint || "")}"/></label>
        <label>Observaciones <input data-edit="notes" value="${esc(record.notes || "")}"/></label>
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
      <div class="ops-import-group-actions">
        <button class="admin-btn secondary" type="button" id="btn-ops-import-save-edit">Guardar y revalidar</button>
        <button class="admin-btn secondary" type="button" id="btn-ops-import-close-edit">Cerrar</button>
      </div>`;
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
      ${blockers.length ? `<p class="ops-import-message" data-kind="error">${esc(blockers.join(" "))}</p>` : ""}`;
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
      const details = (row.detailLines && row.detailLines.length)
        ? row.detailLines.join(" ")
        : [...(row.errors || []), ...(row.missing || [])].join(" ");
      const included = row.decision?.action === "include" || row.decision?.action === "add_experience";
      tr.innerHTML = `
        <td>
          <label class="ops-import-check">
            <input type="checkbox" data-import-line="${row.line}" ${included ? "checked" : ""}/>
            <span>${esc(actionLabel(row.decision?.action))}</span>
          </label>
          <button class="admin-btn secondary" type="button" data-edit-line="${row.line}">Editar</button>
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
        <td>${row.line}</td>
        <td><span class="ops-import-status" data-status="${esc(row.status)}">${esc(statusLabel(row.status))}</span></td>
        <td class="ops-import-flags">${renderIndicators(row.indicators)}</td>
        <td>${esc(cell(row.record, "customerName"))}</td>
        <td>${esc(row.record.channelName || row.record.channelCode || "Pendiente de identificar")}</td>
        <td>${esc(cell(row.record, "email"))}</td>
        <td>${esc(cell(row.record, "experience"))}</td>
        <td>${esc(dash(row.record.activityDate))} ${esc(row.record.activityTime || "")}</td>
        <td>${esc(dash(row.record.passengerCount))}</td>
        <td>${esc(dash(row.record.externalRef))}</td>
        <td>${esc(responsibleLabel(row))}</td>
        <td>${esc(dash(row.record.amount))} ${esc(row.record.currency || "")}</td>
        <td>${esc(details || "—")}</td>`;
      body.appendChild(tr);
    });
    if (editLine) {
      const row = (current?.rows || []).find((item) => item.line === editLine);
      renderEdit(row);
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

  function resetLocal() {
    job = null;
    editLine = null;
    committing = false;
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

  async function applyJob(next) {
    job = next;
    source = next.sourceKind === "text" ? "text" : "csv";
    setSource(source);
    showWorkspace(true);
    if (!next.committed) renderMapping(next);
    renderPreview(next);
    if (next.committed) {
      setMessage("Importación confirmada. No quedó información personal en el trabajo de importación.", "ok");
      return;
    }
    const unmapped = (next.unmappedHeaders || []).join(", ");
    setMessage(
      next.sourceKind === "text"
        ? "Vista previa lista. Revisá, editá y confirmá para crear reservas."
        : unmapped
          ? `Vista previa lista. Columnas sin mapear: ${unmapped}.`
          : "Vista previa lista. Revisá, editá y confirmá para crear reservas.",
      "ok"
    );
  }

  async function patch(body) {
    if (!job?.id || job.committed) return;
    const data = await opsFetch(`/api/ops/imports/${encodeURIComponent(job.id)}`, {
      method: "PATCH",
      json: body
    });
    await applyJob(data.job);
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
    resetLocal();
    setMessage("Importación descartada. No se modificaron reservas.", "ok");
  }

  function readEditPatch() {
    const patch = {};
    document.querySelectorAll("[data-edit]").forEach((input) => {
      patch[input.getAttribute("data-edit")] = input.value;
    });
    return patch;
  }

  async function saveEdit() {
    if (!editLine) return;
    setMessage("Revalidando…");
    await patch({ overrides: { [editLine]: readEditPatch() } });
    setMessage("Registro actualizado. Se recalcularon duplicados, agrupaciones y conflictos.", "ok");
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
    el("ops-import-preview-body")?.addEventListener("click", (ev) => {
      const edit = ev.target.closest("[data-edit-line]");
      if (edit) {
        editLine = Number(edit.getAttribute("data-edit-line"));
        const row = (job?.rows || []).find((item) => item.line === editLine);
        renderEdit(row);
      }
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
        if (canUse) loadChannels().catch((err) => setMessage(err.message, "error"));
      });
    });
  }

  bind();
  window.addEventListener("ops-auth-ready", (ev) => {
    canUse = ALLOWED.has(ev.detail?.role);
    if (el("ops-import-access")) el("ops-import-access").hidden = canUse;
    if (el("ops-import-content")) el("ops-import-content").hidden = !canUse;
    resetLocal();
    setSource("csv");
    setMessage(canUse ? "" : "Solo Administrador y Operaciones pueden importar reservas.");
  });
})();
