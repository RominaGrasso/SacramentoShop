(function () {
  const BOOKING = {
    draft: "Borrador",
    pending_confirmation: "Pendiente de confirmación",
    confirmed: "Confirmada",
    completed: "Realizada",
    cancelled: "Cancelada",
    no_show: "No-show"
  };
  const PAYMENT = {
    unpaid: "Pendiente de pago",
    deposit: "Seña",
    paid: "Pagada",
    invoiced: "Facturada",
    refunded: "Reembolsada"
  };
  const LANG = { es: "Español", en: "Inglés", pt: "Portugués" };
  const ASSIGN = {
    unassigned: "Sin asignación",
    pending: "Pendiente de asignación",
    assigned: "Asignada",
    in_progress: "En curso",
    completed: "Realizada",
    cancelled: "Cancelada"
  };
  const MONEY_RE = /^\d+(\.\d{1,2})?$/;
  const OPS = {
    pending_confirmation: "Pendiente",
    confirmed: "Confirmada",
    completed: "Realizada",
    no_show: "No show",
    cancelled: "Cancelada",
    pending_review: "Pendiente de revisión"
  };
  let role = "";
  let page = 1;
  let sort = "updatedAt";
  let order = "desc";
  let current = null;
  let activities = [];
  let channels = [];
  let guides = [];
  let providers = [];
  let notices = [];
  let saving = false;
  let dirtySeed = "";
  let modalEditing = false;
  let modalParent = null;
  let modalFocusItemId = null;
  const CHANNEL_PENDING_LABEL = "Pendiente de identificar";
  const quick = { incomplete: false, pending: false, unassigned: false, pendingChannel: false };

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
  function status(msg, kind) {
    const box = el("status-msg");
    if (!box) return;
    box.hidden = !msg;
    box.dataset.kind = kind || "";
    box.textContent = msg || "";
  }
  function banner(msg, kind) {
    const modalOpen = el("res-detail-modal") && !el("res-detail-modal").hidden;
    const box = modalOpen ? el("res-modal-banner") || el("res-form-banner") : el("res-form-banner");
    const other = modalOpen ? el("res-form-banner") : el("res-modal-banner");
    if (other) {
      other.hidden = true;
      other.textContent = "";
    }
    if (!box) return;
    box.hidden = !msg;
    box.dataset.kind = kind || "";
    box.textContent = msg || "";
  }

  function defined(value) {
    return value != null && String(value).trim() !== "";
  }

  function orPending(value) {
    return defined(value) ? String(value) : "Por definir";
  }

  function isModalOpen() {
    return Boolean(el("res-detail-modal") && !el("res-detail-modal").hidden);
  }

  function formHost() {
    return el("res-form-host");
  }

  function placeForm(target) {
    const host = formHost();
    if (!host || !target || host.parentElement === target) return;
    target.appendChild(host);
  }

  function syncEditChrome() {
    const save = el("btn-res-save");
    if (save) save.textContent = modalEditing ? "Guardar cambios" : "Guardar";
    if (el("btn-res-discard-edit")) el("btn-res-discard-edit").hidden = !modalEditing;
    if (el("btn-res-close")) el("btn-res-close").hidden = modalEditing;
    if (el("btn-res-modal-edit")) el("btn-res-modal-edit").hidden = modalEditing || role === "guide";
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
    if (!res.ok) {
      const err = new Error(data.error || `Error ${res.status}`);
      err.status = res.status;
      err.code = data.code;
      err.field = data.field;
      err.otherReservations = data.otherReservations;
      err.warnings = data.warnings;
      err.itemIndex = data.itemIndex;
      throw err;
    }
    return data;
  }

  function queryString() {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("pageSize", "20");
    params.set("sort", sort);
    params.set("order", order);
    const q = el("res-search")?.value?.trim();
    if (q) params.set("q", q);
    if (el("res-from")?.value) params.set("from", el("res-from").value);
    if (el("res-to")?.value) params.set("to", el("res-to").value);
    if (el("res-channel")?.value) params.set("channel", el("res-channel").value);
    if (el("res-language")?.value) params.set("language", el("res-language").value);
    if (el("res-activity")?.value) params.set("activityId", el("res-activity").value);
    if (el("res-booking")?.value) params.set("bookingStatus", el("res-booking").value);
    if (el("res-payment")?.value) params.set("paymentStatus", el("res-payment").value);
    if (el("res-assignment")?.value) params.set("assignmentStatus", el("res-assignment").value);
    if (quick.incomplete) params.set("incomplete", "1");
    if (quick.pendingChannel) params.set("pendingChannel", "1");
    if (quick.pending) params.set("pendingConfirmation", "1");
    if (quick.unassigned) params.set("unassigned", "1");
    return params.toString();
  }

  function fillSelect(select, items, valueKey, labelFn, keepEmpty) {
    if (!select) return;
    const currentVal = select.value;
    const emptyLabel = select.options[0]?.textContent || "Todos";
    select.innerHTML = keepEmpty ? `<option value="">${emptyLabel}</option>` : "";
    items.forEach((item) => {
      const opt = document.createElement("option");
      opt.value = item[valueKey];
      opt.textContent = labelFn(item);
      select.appendChild(opt);
    });
    if ([...select.options].some((o) => o.value === currentVal)) select.value = currentVal;
  }

  function parseMoneyInput(value) {
    if (value == null || String(value).trim() === "") return { ok: true, value: null };
    const text = String(value).trim().replace(",", ".");
    if (!MONEY_RE.test(text)) return { ok: false };
    return { ok: true, value: text.includes(".") ? text : `${text}.00` };
  }

  function guideOptions(selected, historicalName) {
    const opts = [
      `<option value="pending"${!selected || selected === "pending" ? " selected" : ""}>Pendiente de asignación</option>`,
      `<option value="none"${selected === "none" ? " selected" : ""}>No requiere responsable</option>`
    ];
    guides.forEach((g) => {
      opts.push(
        `<option value="${esc(g.id)}"${String(selected) === String(g.id) ? " selected" : ""}>${esc(g.name)}</option>`
      );
    });
    providers.forEach((p) => {
      const val = `provider:${p.id}`;
      opts.push(`<option value="${esc(val)}"${String(selected) === val ? " selected" : ""}>${esc(p.name)}</option>`);
    });
    if (selected === "provider") opts.push(`<option value="provider" selected>Proveedor (sin especificar)</option>`);
    else if (selected && !["none", "pending"].includes(selected) &&
      !guides.some((g) => g.id === selected) && !providers.some((p) => `provider:${p.id}` === selected)) {
      opts.push(`<option value="${esc(selected)}" selected>${esc(historicalName || "Responsable histórico")} (no disponible para nuevas asignaciones)</option>`);
    }
    return opts.join("");
  }

  function itemRowHtml(item, idx) {
    const id = item?.id || "";
    const act = item?.activityId || activities[0]?.id || "";
    const date = String(item?.requestedDate || dateFromIso(item?.requestedStart) || "").slice(0, 10);
    const time = toHm(item?.requestedTime) || timeFromIso(item?.requestedStart);
    const startKind = item?.startLocationKind || (item?.pickupPoint ? "pickup" : item?.meetingPoint ? "meeting" : "unset");
    const pickupOn = startKind === "pickup";
    const meetOn = startKind === "meeting";
    const modality = effectiveModality(act);
    const viatorWalking = isViatorWalking(act);
    return `<div class="res-item-card" data-item-id="${esc(id)}">
      <div class="res-item-head"><strong>Experiencia ${idx + 1}</strong>
        ${id ? `<button type="button" class="admin-link-btn js-cancel-item">Cancelar experiencia</button>` : `<button type="button" class="admin-link-btn js-remove-item">Quitar experiencia</button>`}
      </div>
      <div class="res-grid-2">
        <div><label>Actividad</label><select class="js-act">${activities
          .map((a) => `<option value="${esc(a.id)}"${a.id === act ? " selected" : ""}>${esc(a.name)}</option>`)
          .join("")}</select>${publicLinkHtml(act)}</div>
        <div><label>Adultos</label><input class="js-adults" type="number" min="0" step="1" value="${esc(item?.adultCount ?? "")}"/></div>
        <div><label>Menores</label><input class="js-children" type="number" min="0" step="1" value="${esc(item?.childCount ?? "")}"/></div>
        <div><label>Idioma</label><select class="js-lang"><option value="">Pendiente</option><option value="es"${item?.language === "es" ? " selected" : ""}>Español</option><option value="en"${item?.language === "en" ? " selected" : ""}>Inglés</option><option value="pt"${item?.language === "pt" ? " selected" : ""}>Portugués</option></select></div>
        <div><label>Fecha</label><input class="js-date" type="date" value="${esc(date)}"/><p class="res-field-error"></p></div>
        <div><label>Hora (24 h)</label><input class="js-time" type="time" step="60" value="${esc(time)}"/><p class="res-field-error"></p></div>
        <div class="res-start-wrap">
          <label class="res-check-label"><input class="js-start-pickup" type="checkbox"${pickupOn ? " checked" : ""}/> Lugar de recogida</label>
          <input class="js-pick" placeholder="Puerto, hotel, dirección..." ${pickupOn ? "" : "hidden "}value="${esc(pickupOn ? item?.pickupPoint || "" : "")}"/>
          <label class="res-check-label"><input class="js-start-meet" type="checkbox"${meetOn ? " checked" : ""}/> Punto de encuentro</label>
          <p class="res-help js-meet-help"${meetOn ? "" : " hidden"}>Plaza de Armas</p>
        </div>
        <div><label>Responsable</label><select class="js-guide">${guideOptions(item?.guideAssignment, item?.assignedGuideName || item?.assignedProviderName)}</select>
          <p class="res-help js-guide-check" hidden>Si hay un conflicto de disponibilidad o capacidades, se te pedirá confirmar la excepción al guardar. Esto no confirma disponibilidad.</p></div>
        <div><label>Modalidad</label><p class="res-help js-modality">${esc(modalityLabel(modality))}</p>
          <p class="res-help js-modality-warning"${viatorWalking ? "" : " hidden"}>Las reservas de Walking Tour provenientes de Viator son privadas y no pueden agruparse con otras reservas.</p></div>
      </div>
    </div>`;
  }

  function selectedChannelCode() {
    const selected = el("res-f-channel")?.value;
    if (!selected) return "";
    return channels.find((channel) => channel.id === selected)?.code || current?.channelCode || "";
  }

  function effectiveModality(activityId, channelCode = selectedChannelCode()) {
    const activity = activities.find((entry) => entry.id === activityId);
    if (!activity) return null;
    if (activity.operationKind !== "regular") return activity.operationKind;
    if (!channelCode) return null;
    return activity.slug === "walking-tour" && channelCode === "viator" ? "private" : "regular";
  }

  function isViatorWalking(activityId) {
    const activity = activities.find((entry) => entry.id === activityId);
    return activity?.slug === "walking-tour" && activity.operationKind === "regular" && selectedChannelCode() === "viator";
  }

  function modalityLabel(kind) {
    if (kind === "private") return "Privada";
    if (kind === "exclusive") return "Exclusiva";
    if (kind === "regular") return "Regular / Compartida";
    return "Por definir";
  }

  function isWebChannel() {
    return selectedChannelCode() === "web";
  }

  function publicLinkHtml(activityId) {
    const act = activities.find((a) => a.id === activityId);
    const show = isWebChannel() && act?.isPublicCatalog && act?.publicUrl;
    const href = show ? act.publicUrl : "#";
    return `<div class="res-public-link-wrap"${show ? "" : " hidden"}>
      <a class="res-public-link js-public-link" href="${esc(href)}" rel="noopener noreferrer" target="_blank">Ver experiencia en la web <span aria-hidden="true">↗</span></a>
      <p class="res-help">Consultá la descripción y los servicios incluidos en esta experiencia.</p>
    </div>`;
  }

  function refreshPublicLinks() {
    const web = isWebChannel();
    document.querySelectorAll("#res-items .res-item-card").forEach((card) => {
      const wrap = card.querySelector(".res-public-link-wrap");
      const link = card.querySelector(".js-public-link");
      const act = activities.find((a) => a.id === card.querySelector(".js-act")?.value);
      const show = web && act?.isPublicCatalog && act?.publicUrl;
      if (wrap) wrap.hidden = !show;
      if (link) {
        link.href = show ? act.publicUrl : "#";
        if (show) link.setAttribute("target", "_blank");
      }
    });
  }

  function toHm(value) {
    if (!value) return "";
    const match = String(value).match(/(\d{2}:\d{2})/);
    return match ? match[1] : "";
  }

  function dateFromIso(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Montevideo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(d);
  }
  function timeFromIso(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/Montevideo",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(d);
  }

  function applyFinanceLock(root) {
    const finance = role === "finance";
    if (!root) return;
    root.querySelectorAll("input, select, textarea, button").forEach((node) => {
      if (node.id === "btn-res-close" || node.id === "btn-res-save") return;
      const financial = /res-pay-|res-guide-collect/.test(
        node.id + " " + node.className
      );
      if (finance && !financial) {
        if (node.tagName === "BUTTON") node.hidden = true;
        else node.disabled = true;
      }
    });
  }

  function readItemCard(card) {
    const itemId = card.getAttribute("data-item-id") || undefined;
    const live = current?.items?.find((i) => i.id === itemId);
    const date = card.querySelector(".js-date")?.value || "";
    const time = card.querySelector(".js-time")?.value || "";
    const requestedStart = date && time ? `${date}T${time}:00-03:00` : undefined;
    const guideAssignment = card.querySelector(".js-guide")?.value || "pending";
    return {
      id: itemId || undefined,
      version: live?.version,
      activityId: card.querySelector(".js-act")?.value,
      language: card.querySelector(".js-lang")?.value || undefined,
      adultCount: card.querySelector(".js-adults")?.value === "" ? undefined : Number(card.querySelector(".js-adults").value),
      childCount: card.querySelector(".js-children")?.value === "" ? undefined : Number(card.querySelector(".js-children").value),
      requestedDate: date || undefined,
      requestedTime: time || undefined,
      requestedStart,
      startLocationKind: (() => {
        const pickup = card.querySelector(".js-start-pickup")?.checked;
        const meet = card.querySelector(".js-start-meet")?.checked;
        if (pickup) return "pickup";
        if (meet) return "meeting";
        return "unset";
      })(),
      pickupPoint: card.querySelector(".js-start-pickup")?.checked ? card.querySelector(".js-pick")?.value : undefined,
      meetingPoint: card.querySelector(".js-start-meet")?.checked ? "Plaza de Armas" : undefined,
      guideAssignment
    };
  }

  function refreshItemUi(card) {
    const guide = card.querySelector(".js-guide")?.value || "";
    const help = card.querySelector(".js-guide-check");
    if (help) help.hidden = !guides.some((entry) => entry.id === guide);
    const pickupOn = card.querySelector(".js-start-pickup")?.checked;
    const meetOn = card.querySelector(".js-start-meet")?.checked;
    const pick = card.querySelector(".js-pick");
    const meetHelp = card.querySelector(".js-meet-help");
    if (pick) pick.hidden = !pickupOn;
    if (meetHelp) meetHelp.hidden = !meetOn;
    const activityId = card.querySelector(".js-act")?.value;
    const modality = card.querySelector(".js-modality");
    const warning = card.querySelector(".js-modality-warning");
    if (modality) modality.textContent = modalityLabel(effectiveModality(activityId));
    if (warning) warning.hidden = !isViatorWalking(activityId);
  }

  function refreshPayUi() {
    const guideIds = assignedGuideIds();
    const collect = el("res-guide-collect");
    const canCollect = guideIds.length === 1;
    if (collect?.querySelector('option[value="yes"]')) {
      collect.querySelector('option[value="yes"]').disabled = !canCollect;
    }
    if (collect?.value === "yes" && !canCollect) collect.value = "no";
    const shouldCollect = collect?.value === "yes" && canCollect;
    const amountWrap = el("res-pay-amount-wrap");
    if (amountWrap) amountWrap.hidden = !shouldCollect;
    const hint = el("res-pay-hint");
    const cashDue = el("res-pay-cash-due")?.value;
    const cashCur = el("res-pay-cash-currency")?.value || "USD";
    if (hint) {
      if (shouldCollect) {
        hint.textContent = cashDue
          ? `El guía asignado debe cobrar ${cashCur} ${cashDue} al pasajero.`
          : "Indicá el importe total que el guía debe cobrar.";
      } else if (!canCollect && collect) {
        hint.textContent = guideIds.length > 1
          ? "Hay más de un guía asignado. No se puede generar una única instrucción de cobro."
          : "El guía no debe cobrarle al pasajero.";
      } else hint.textContent = "El guía no debe cobrarle al pasajero.";
    }
    document.querySelectorAll("#res-items .res-item-card").forEach(refreshItemUi);
  }

  function assignedGuideIds() {
    return [...new Set([...document.querySelectorAll("#res-items .js-guide")]
      .map((select) => select.value)
      .filter((value) => value && value !== "pending" && value !== "none" && !value.startsWith("provider")))];
  }

  function readPayee() {
    const guides = assignedGuideIds();
    if (el("res-guide-collect")?.value === "yes" && guides.length === 1) {
      return { collectionPayee: "guide", collectionGuideId: guides[0], cashToGuide: "yes" };
    }
    return { collectionPayee: "sacramento", collectionGuideId: null, cashToGuide: "no" };
  }

  function responsibleLabel(item) {
    if (item?.assignedGuideName) return item.assignedGuideName;
    if (item?.assignedProviderName) return item.assignedProviderName;
    if (item?.responsibleKind === "none") return "No requiere responsable";
    return "Por definir";
  }

  function startLocationLabel(item) {
    if (item?.startLocationKind === "meeting") return "Plaza de Armas";
    if (item?.startLocationKind === "pickup") return item.pickupPoint || "Por definir";
    return "";
  }

  function publicUrlForItem(item, reservation) {
    if (reservation?.channelCode !== "web") return null;
    const act = activities.find((a) => a.id === item.activityId);
    return act?.isPublicCatalog && act?.publicUrl ? act.publicUrl : null;
  }

  function noticeForItem(item) {
    return notices.find((n) => n.activityId === item.activityId && n.isActive)?.message || null;
  }

  function detailPair(label, value, { pending = false } = {}) {
    if (!pending && !defined(value)) return "";
    return `<div><dt>${esc(label)}</dt><dd>${esc(pending ? orPending(value) : value)}</dd></div>`;
  }

  function itemDetailHtml(item, reservation, focused) {
    const pax =
      item.adultCount != null || item.childCount != null
        ? String((item.adultCount || 0) + (item.childCount || 0))
        : item.passengerCount;
    const whenDate = item.requestedDate || dateFromIso(item.requestedStart);
    const whenTime = toHm(item.requestedTime) || timeFromIso(item.requestedStart);
    const start = startLocationLabel(item);
    const url = publicUrlForItem(item, reservation);
    const notice = noticeForItem(item);
    const ops = item.opsStatusLabel || OPS[item.derivedOpsStatus || item.opsStatus] || item.opsStatus;
    return `<article class="res-detail-item${focused ? " is-focused" : ""}">
      <h5>${esc(item.activityName || "Experiencia")}${focused && reservation.items?.filter((i) => !i.cancelledAt).length > 1 ? " · seleccionada" : ""}</h5>
      <dl class="res-detail-grid">
        ${detailPair("Actividad", item.activityName, { pending: true })}
        ${detailPair("Fecha", whenDate, { pending: true })}
        ${detailPair("Hora", whenTime, { pending: true })}
        ${detailPair("Pasajeros", pax, { pending: true })}
        ${detailPair("Idioma", LANG[item.language] || item.language, { pending: true })}
        ${detailPair("Modalidad", modalityLabel(item.operationKind), { pending: true })}
        ${detailPair("Responsable", responsibleLabel(item), { pending: true })}
        ${start ? detailPair(item.startLocationKind === "meeting" ? "Punto de encuentro" : "Lugar de recogida", start) : ""}
        ${detailPair("Estado operativo", ops)}
      </dl>
      ${
        (role === "admin" || role === "operations") && item.id
          ? `<form class="res-ops-correct" data-item-id="${esc(item.id)}" data-version="${esc(item.version ?? "")}">
              <label>Corregir resultado
                <select name="opsStatus">${Object.entries(OPS).map(([value, label]) =>
                  `<option value="${esc(value)}"${(item.opsStatus || item.derivedOpsStatus) === value ? " selected" : ""}>${esc(label)}</option>`
                ).join("")}</select>
              </label>
              <label>Observación
                <input maxlength="500" name="observation" type="text" placeholder="Opcional"/>
              </label>
              <button class="admin-btn secondary" type="submit">Aplicar corrección</button>
            </form>`
          : ""
      }
      ${
        url
          ? `<p class="res-public-link-wrap"><a class="res-public-link" href="${esc(url)}" rel="noopener noreferrer" target="_blank">Ver experiencia en la web <span aria-hidden="true">↗</span></a></p>`
          : ""
      }
      ${notice ? `<p class="ops-notice-banner">${esc(notice)}</p>` : ""}
    </article>`;
  }

  function financeHtml(reservation) {
    const pendingChannel = reservation.channelPending || !reservation.channelId;
    const classification = pendingChannel
      ? `<p class="ops-notice-banner">Pendiente de clasificación comercial. Canal: ${esc(CHANNEL_PENDING_LABEL)}.</p>`
      : "";
    const active = reservation.collectionPayee === "guide" || reservation.cashToGuide === "yes";
    const instruction = active
      ? defined(reservation.passengerCashDue)
        ? `El guía debe cobrarle al pasajero ${reservation.passengerCashCurrency || "USD"} ${reservation.passengerCashDue}.`
        : "El guía debe cobrarle al pasajero. Importe pendiente de definir."
      : reservation.collectionPayee === "undecided" || reservation.cashToGuide === "undecided"
        ? "Instrucción de cobro pendiente de definir."
        : "El guía no debe cobrarle al pasajero.";
    return `<section class="res-detail-block"><h4>Cobro operativo</h4>${classification}<p>${esc(instruction)}</p></section>`;
  }

  function renderReadView(reservation) {
    const box = el("res-detail-read");
    if (!box || !reservation) return;
    const live = (reservation.items || []).filter((i) => !i.cancelledAt || i.id === modalFocusItemId);
    const focus = live.find((i) => i.id === modalFocusItemId) || live[0];
    const customer = reservation.customer || {};
    const name = [customer.firstName, customer.lastName].filter(Boolean).join(" ");
    box.innerHTML = `
      <section class="res-detail-block">
        <h4>Cliente</h4>
        <dl class="res-detail-grid">
          ${detailPair("Nombre", name, { pending: true })}
          ${defined(customer.phone) ? detailPair("Teléfono", customer.phone) : ""}
          ${defined(customer.email) ? detailPair("Email", customer.email) : ""}
        </dl>
      </section>
      <section class="res-detail-block">
        <h4>Experiencia${live.length > 1 ? "s" : ""}</h4>
        ${live.map((item) => itemDetailHtml(item, reservation, focus && item.id === focus.id)).join("") || "<p class='ops-placeholder'>Sin experiencias.</p>"}
      </section>
      ${role === "guide" ? "" : financeHtml(reservation)}`;
    const title = el("res-modal-title");
    if (title) title.textContent = focus?.activityName || name || "Reserva";
    const ops = el("res-modal-ops");
    if (ops) {
      const key = focus?.derivedOpsStatus || focus?.opsStatus;
      ops.textContent = focus?.opsStatusLabel || OPS[key] || key || "Por definir";
    }
    const ch = el("res-modal-channel");
    if (ch) ch.textContent = reservation.channelName || CHANNEL_PENDING_LABEL;
    bindOpsCorrections(box, reservation);
  }

  function historyLabel(event) {
    if (event.type === "ops_status_changed") return "Resultado operativo";
    return event.type;
  }

  function historyDetail(event) {
    if (event.type !== "ops_status_changed" || !event.payload) return "";
    const from = OPS[event.payload.from] || event.payload.from || "";
    const to = OPS[event.payload.to] || event.payload.to || "";
    const observation = event.payload.observation ? ` · ${event.payload.observation}` : "";
    return ` · ${esc(from)} → ${esc(to)}${esc(observation)}`;
  }

  function bindOpsCorrections(root, reservation) {
    if (!root || !reservation) return;
    root.querySelectorAll(".res-ops-correct").forEach((form) => {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const itemId = form.getAttribute("data-item-id");
        const version = form.getAttribute("data-version");
        const opsStatus = form.opsStatus?.value;
        const observation = form.observation?.value;
        if (!itemId || !opsStatus) return;
        if (!window.confirm("¿Corregir el resultado operativo? El cambio queda en el historial.")) return;
        try {
          const data = await opsFetch(`/api/ops/reservations/${reservation.id}/items/${itemId}/ops-status`, {
            method: "PATCH",
            json: { opsStatus, observation, version: version ? Number(version) : undefined }
          });
          current = data.reservation;
          renderReadView(data.reservation);
          await loadList();
          window.dispatchEvent(new CustomEvent("ops-reservation-changed"));
          banner("Resultado operativo actualizado.", "ok");
        } catch (error) {
          banner(error.message, "error");
          if (error.status === 409) {
            try {
              const fresh = await opsFetch(`/api/ops/reservations/${reservation.id}`);
              current = fresh.reservation;
              renderReadView(fresh.reservation);
            } catch {
              /* keep the conflict message */
            }
          }
        }
      });
    });
  }

  function showModalRead(reservation) {
    modalEditing = false;
    const modal = el("res-detail-modal");
    if (!modal) return;
    modal.hidden = false;
    el("res-detail-read").hidden = false;
    if (el("res-detail-edit")) el("res-detail-edit").hidden = true;
    if (el("res-editor")) el("res-editor").hidden = true;
    placeForm(el("res-editor"));
    renderReadView(reservation);
    syncEditChrome();
    document.body.style.overflow = "hidden";
  }

  async function enterModalEdit() {
    if (!current) return;
    const opened = current;
    try { await loadResponsibles(); } catch (error) { banner(error.message, "error"); }
    if (opened !== current || !isModalOpen() || modalEditing) return;
    modalEditing = true;
    el("res-detail-read").hidden = true;
    const pane = el("res-detail-edit");
    pane.hidden = false;
    placeForm(pane);
    renderEditor(current, { inModal: true });
    syncEditChrome();
  }

  async function discardModalEdit() {
    if (dirtySeed && snapshot() !== dirtySeed) {
      if (!window.confirm("Hay cambios sin guardar. ¿Descartarlos?")) return;
    }
    try {
      const data = await opsFetch(`/api/ops/reservations/${current.id}`);
      current = data.reservation;
      showModalRead(current);
      banner("", "");
    } catch (e) {
      banner(e.message, "error");
    }
  }

  async function closeModal({ force = false } = {}) {
    if (!force && modalEditing && dirtySeed && snapshot() !== dirtySeed) {
      if (!window.confirm("Hay cambios sin guardar. ¿Cerrar y descartarlos?")) return;
    }
    modalEditing = false;
    modalFocusItemId = null;
    el("res-detail-modal").hidden = true;
    el("res-detail-read").hidden = false;
    if (el("res-detail-edit")) el("res-detail-edit").hidden = true;
    placeForm(el("res-editor"));
    if (el("res-editor")) el("res-editor").hidden = true;
    current = null;
    dirtySeed = "";
    banner("", "");
    syncEditChrome();
    document.body.style.overflow = "";
    if (modalParent) {
      const { home, next, inertContent, onClose } = modalParent;
      modalParent = null;
      home.insertBefore(el("res-detail-modal"), next);
      inertContent.inert = false;
      if (!force) onClose?.();
    }
  }

  function clearFieldErrors() {
    document.querySelectorAll("#res-form .res-field-error").forEach((n) => {
      n.textContent = "";
    });
    document.querySelectorAll("#res-form [aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
  }

  function setError(node, message) {
    if (!node) return;
    node.setAttribute("aria-invalid", "true");
    const wrap = node.closest(".res-money")?.parentElement || node.closest("div");
    const err =
      wrap?.querySelector(".res-field-error") ||
      (node.id ? document.querySelector(`[data-for="${node.id}"]`) : null);
    if (err) err.textContent = message;
  }

  function validateForm(payload) {
    clearFieldErrors();
    const errors = [];
    payload.items.forEach((item, idx) => {
      const card = document.querySelectorAll("#res-items .res-item-card")[idx];
      if (!item.activityId) {
        setError(card.querySelector(".js-act"), "Elegí una experiencia.");
        errors.push(card.querySelector(".js-act"));
      }
    });
    const parsedCash = parseMoneyInput(payload.passengerCashDue);
    if (el("res-pay-cash-due") && el("res-pay-cash-due").value && !parsedCash.ok) {
      setError(el("res-pay-cash-due"), "Importe inválido.");
      errors.push(el("res-pay-cash-due"));
    }
    if (el("res-guide-collect")?.value === "yes" && assignedGuideIds().length !== 1) {
      setError(el("res-guide-collect"), "Para indicar un cobro debe haber un único guía asignado.");
      errors.push(el("res-guide-collect"));
    }
    if (el("res-guide-collect")?.value === "yes" && !el("res-pay-cash-due")?.value) {
      setError(el("res-pay-cash-due"), "Ingresá el importe total que debe cobrar el guía.");
      errors.push(el("res-pay-cash-due"));
    }
    if (errors[0]) errors[0].scrollIntoView({ block: "center", behavior: "instant" });
    return errors.length === 0;
  }

  function collectPayload() {
    const items = [...document.querySelectorAll("#res-items .res-item-card")].map(readItemCard);
    const payee = readPayee();
    const guideCollects = payee.cashToGuide === "yes";
    return {
      version: current?.version,
      channelId: el("res-f-channel").value,
      bookingStatus: el("res-f-booking").value,
      cashToGuide: payee.cashToGuide,
      collectionPayee: payee.collectionPayee,
      collectionGuideId: payee.collectionGuideId,
      passengerCashDue: guideCollects ? el("res-pay-cash-due")?.value || undefined : null,
      passengerCashCurrency: guideCollects ? el("res-pay-cash-currency")?.value || "USD" : undefined,
      customer: {
        id: current?.customer?.id,
        firstName: el("res-c-first").value,
        lastName: el("res-c-last").value,
        phone: el("res-c-phone").value,
        email: el("res-c-email").value
      },
      items
    };
  }

  function snapshot() {
    return JSON.stringify(collectPayload());
  }

  function resetCreateEditor({ hide = true } = {}) {
    if (modalEditing) return;
    placeForm(el("res-editor"));
    el("res-form")?.reset();
    clearFieldErrors();
    el("res-items")?.replaceChildren();
    el("res-pending")?.replaceChildren();
    el("res-history")?.replaceChildren();
    if (el("res-history-wrap")) el("res-history-wrap").open = false;
    if (el("res-form-banner")) {
      el("res-form-banner").hidden = true;
      el("res-form-banner").textContent = "";
      el("res-form-banner").dataset.kind = "";
    }
    if (el("res-editor-title")) el("res-editor-title").textContent = "Nueva reserva";
    if (el("res-editor")) el("res-editor").hidden = hide;
    current = null;
    dirtySeed = "";
    modalFocusItemId = null;
    syncEditChrome();
  }

  function needsCompatibilityCheck(item) {
    return Boolean(item.activityId && item.language && item.requestedDate && item.requestedTime)
      && effectiveModality(item.activityId) === "regular";
  }

  function shouldReconcileDeparture(item) {
    if (!item.id) return true;
    const original = current?.items?.find((candidate) => candidate.id === item.id);
    if (!original || selectedChannelCode() !== current?.channelCode) return true;
    const key = (entry) => JSON.stringify([
      entry.activityId || "",
      entry.requestedDate || dateFromIso(entry.requestedStart) || "",
      toHm(entry.requestedTime) || timeFromIso(entry.requestedStart) || "",
      entry.language || ""
    ]);
    return key(item) !== key(original);
  }

  function chooseCompatibleDeparture(match, item) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "res-compatible-dialog";
      dialog.setAttribute("aria-labelledby", "res-compatible-title");
      const dateTime = new Intl.DateTimeFormat("es-UY", {
        timeZone: "America/Montevideo", dateStyle: "short", timeStyle: "short"
      });
      dialog.innerHTML = `<form method="dialog">
        <h3 id="res-compatible-title">Encontramos una salida compatible</h3>
        <p>Ya existe una salida regular para esta experiencia en la misma fecha, horario e idioma.</p>
        <fieldset><legend>${esc(activities.find((activity) => activity.id === item.activityId)?.name || "Experiencia")}</legend>
          ${match.candidates.map((candidate, index) => `<label class="res-compatible-option">
            <input ${index === 0 ? "checked" : ""} name="departure" type="radio" value="${esc(candidate.departureId)}">
            <span><strong>${esc(dateTime.format(new Date(candidate.startsAt)))} · ${esc(LANG[candidate.language] || candidate.language)}</strong>
              <span>Responsable: ${esc(candidate.responsibleName || "Pendiente")}</span>
              <span>Pasajeros actuales: ${esc(candidate.currentPassengers)} · Nuevos: ${esc(candidate.newPassengers ?? "—")} · Total: ${esc(candidate.totalPassengers ?? "—")}</span>
              ${candidate.warnings?.length ? `<em>${candidate.warnings.map(esc).join(" ")}</em>` : ""}
            </span>
          </label>`).join("")}
        </fieldset>
        <div class="admin-actions">
          <button class="admin-btn secondary" data-compatible-cancel type="button">Volver al formulario</button>
          <button class="admin-btn secondary" data-compatible-independent type="button">Crear salida independiente</button>
          <button class="admin-btn" data-compatible-join type="button">Sumar a la salida existente</button>
        </div>
      </form>`;
      const finish = (choice) => {
        dialog.close();
        dialog.remove();
        resolve(choice);
      };
      dialog.querySelector("[data-compatible-cancel]").addEventListener("click", () => finish(null));
      dialog.querySelector("[data-compatible-independent]").addEventListener("click", () => finish({ mode: "independent" }));
      dialog.querySelector("[data-compatible-join]").addEventListener("click", () => finish({
        mode: "join", departureId: dialog.querySelector('[name="departure"]:checked').value
      }));
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(null);
      });
      document.body.append(dialog);
      dialog.showModal();
      dialog.querySelector('[name="departure"]:checked').focus();
    });
  }

  function chooseGuideAlternative(advice, item) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "res-compatible-dialog";
      dialog.setAttribute("aria-labelledby", "res-guide-recommendation-title");
      const alternatives = advice.alternatives || [];
      dialog.innerHTML = `<form method="dialog">
        <h3 id="res-guide-recommendation-title">Revisá la asignación del guía</h3>
        <p>${esc(activities.find((activity) => activity.id === item.activityId)?.name || "Experiencia")}</p>
        <ul>${(advice.selectedIssues || []).map((issue) => `<li>${esc(issue)}</li>`).join("")}</ul>
        ${alternatives.length ? `<fieldset><legend>Guías alternativos disponibles</legend>
          ${alternatives.map((alternative, index) => `<label class="res-compatible-option">
            <input ${index === 0 ? "checked" : ""} name="guide" type="radio" value="${esc(alternative.guideId)}">
            <span><strong>${esc(alternative.name)}</strong>
              <span>Idioma compatible: ${esc(LANG[alternative.language] || alternative.language)}</span>
              <span>${esc(alternative.availability)}</span>
              <em>${esc(alternative.reason)}</em>
            </span>
          </label>`).join("")}
        </fieldset>` : "<p>No encontramos guías alternativos cuya disponibilidad pueda comprobarse para todo el intervalo.</p>"}
        <div class="admin-actions">
          ${advice.selectedGuideId && advice.selectedQualified
            ? '<button class="admin-btn secondary" data-guide-keep type="button">Mantener guía y revisar excepción</button>'
            : ""}
          <button class="admin-btn secondary" data-guide-pending type="button">Dejar pendiente</button>
          ${alternatives.length ? '<button class="admin-btn" data-guide-select type="button">Seleccionar alternativa</button>' : ""}
        </div>
      </form>`;
      const finish = (choice) => {
        dialog.close();
        dialog.remove();
        resolve(choice);
      };
      dialog.querySelector("[data-guide-keep]")?.addEventListener("click", () => finish({ mode: "keep" }));
      dialog.querySelector("[data-guide-pending]").addEventListener("click", () => finish({ mode: "pending" }));
      dialog.querySelector("[data-guide-select]")?.addEventListener("click", () => finish({
        mode: "guide", guideId: dialog.querySelector('[name="guide"]:checked').value
      }));
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(null);
      });
      document.body.append(dialog);
      dialog.showModal();
      (dialog.querySelector('[name="guide"]:checked') || dialog.querySelector("[data-guide-pending]")).focus();
    });
  }

  function applyGuideChoice(payload, payloadIndex, choice) {
    if (!choice || choice.mode === "keep") return;
    const guideAssignment = choice.mode === "guide" ? choice.guideId : "pending";
    payload.items[payloadIndex].guideAssignment = guideAssignment;
    const card = document.querySelectorAll("#res-items .res-item-card")[payloadIndex];
    const select = card?.querySelector(".js-guide");
    if (select && [...select.options].some((option) => option.value === guideAssignment)) {
      select.value = guideAssignment;
    }
    refreshPayUi();
  }

  function syncCollectionPayload(payload) {
    const payee = readPayee();
    payload.cashToGuide = payee.cashToGuide;
    payload.collectionPayee = payee.collectionPayee;
    payload.collectionGuideId = payee.collectionGuideId;
    if (payee.cashToGuide !== "yes") {
      payload.passengerCashDue = null;
      payload.passengerCashCurrency = undefined;
    }
  }

  async function applyCompatibilityChoices(payload) {
    const candidates = payload.items.map((item, index) => ({ item, index })).filter(({ item }) => needsCompatibilityCheck(item));
    if (!candidates.length) return true;
    for (const { item, index } of candidates) {
      if (shouldReconcileDeparture(item)) payload.items[index].departureChoice = { mode: "independent" };
    }
    const result = await opsFetch("/api/ops/reservations/compatible-departures", {
      method: "POST", json: { channelId: payload.channelId, items: candidates.map(({ item }) => item) }
    });
    const joined = new Set();
    for (const match of result.matches || []) {
      const target = candidates[match.itemIndex];
      if (!target) continue;
      const choice = await chooseCompatibleDeparture(match, target.item);
      if (!choice) return false;
      payload.items[target.index].departureChoice = choice;
      if (choice.mode === "join") {
        joined.add(target.index);
        const selected = match.candidates.find((candidate) => candidate.departureId === choice.departureId);
        if (selected?.responsibleKind === "guide" && selected.responsibleId) {
          applyGuideChoice(payload, target.index, { mode: "guide", guideId: selected.responsibleId });
        } else if (selected?.responsibleKind === "provider" && selected.responsibleId) {
          applyGuideChoice(payload, target.index, { mode: "guide", guideId: `provider:${selected.responsibleId}` });
        }
      }
    }
    for (const advice of result.recommendations || []) {
      const target = candidates[advice.itemIndex];
      if (!target || joined.has(target.index) || advice.selectedCompatible ||
          advice.responsibleKind === "provider" || advice.responsibleKind === "none") continue;
      const choice = await chooseGuideAlternative(advice, target.item);
      if (!choice) return false;
      applyGuideChoice(payload, target.index, choice);
    }
    syncCollectionPayload(payload);
    return true;
  }

  function renderEditor(reservation, { inModal = false } = {}) {
    const editor = el("res-editor");
    if (!editor) return;
    if (!inModal) {
      modalEditing = false;
      if (el("res-detail-modal")) el("res-detail-modal").hidden = true;
      document.body.style.overflow = "";
      placeForm(editor);
      editor.hidden = false;
      editor.scrollIntoView({ block: "start", behavior: "instant" });
      syncEditChrome();
    } else {
      editor.hidden = true;
    }
    current = reservation;
    const customerLabel = reservation
      ? [reservation.customer?.firstName, reservation.customer?.lastName].filter(Boolean).join(" ") || "Reserva"
      : "";
    el("res-editor-title").textContent = reservation ? customerLabel : "Nueva reserva";
    fillSelect(el("res-f-channel"), channels, "id", (c) => c.name, true);
    if (el("res-f-channel")?.options[0]) el("res-f-channel").options[0].textContent = CHANNEL_PENDING_LABEL;
    if (reservation?.channelId && ![...el("res-f-channel").options].some((o) => o.value === reservation.channelId)) {
      const opt = document.createElement("option");
      opt.value = reservation.channelId;
      opt.textContent = reservation.channelName || reservation.channelCode || "Canal histórico";
      el("res-f-channel").appendChild(opt);
    }
    if (reservation) {
      el("res-f-channel").value = reservation.channelId || "";
      el("res-f-booking").value = reservation.bookingStatus;
      const guideCollects = reservation.collectionPayee === "guide" || reservation.cashToGuide === "yes";
      if (el("res-guide-collect")) el("res-guide-collect").value = guideCollects ? "yes" : "no";
      if (el("res-pay-cash-due")) el("res-pay-cash-due").value = guideCollects ? reservation.passengerCashDue || "" : "";
      if (el("res-pay-cash-currency")) el("res-pay-cash-currency").value = reservation.passengerCashCurrency || reservation.currency || "USD";
      el("res-c-first").value = reservation.customer?.firstName || "";
      el("res-c-last").value = reservation.customer?.lastName || "";
      el("res-c-phone").value = reservation.customer?.phone || "";
      el("res-c-email").value = reservation.customer?.email || "";
    } else {
      el("res-form").reset();
      el("res-f-booking").value = "draft";
      if (el("res-guide-collect")) el("res-guide-collect").value = "no";
      if (el("res-pay-cash-due")) el("res-pay-cash-due").value = "";
      if (el("res-pay-cash-currency")) el("res-pay-cash-currency").value = "USD";
      if (el("res-f-channel")) el("res-f-channel").value = "";
    }
    const pending = el("res-pending");
    pending.innerHTML = (reservation?.pendingFields || []).map((p) => `<span>${esc(p)}</span>`).join("");
    const rawItems = reservation?.items?.length ? reservation.items.filter((i) => !i.cancelledAt) : [{}];
    el("res-items").innerHTML = rawItems
      .map((item, idx) =>
        itemRowHtml(
          {
            ...item,
            requestedDate: item.requestedDate || dateFromIso(item.requestedStart),
            requestedTime: item.requestedTime || timeFromIso(item.requestedStart)
          },
          idx
        )
      )
      .join("");
    bindItemButtons();
    const hist = el("res-history");
    hist.innerHTML =
      (reservation?.history || [])
        .map((h) => `<p><strong>${esc(historyLabel(h))}</strong> · ${esc(h.at)} · ${esc(h.actor || "sistema")}${historyDetail(h)}</p>`)
        .join("") || "<p class='ops-placeholder'>Sin movimientos.</p>";
    const canOps = role === "admin" || role === "operations";
    el("btn-res-cancel").hidden = !canOps || !reservation;
    el("btn-res-add-item").hidden = !canOps;
    if (el("btn-res-new")) el("btn-res-new").hidden = role === "finance";
    applyFinanceLock(formHost() || editor);
    refreshPayUi();
    refreshPublicLinks();
    dirtySeed = snapshot();
  }

  function bindItemButtons() {
    el("res-items").querySelectorAll(".js-remove-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const card = btn.closest(".res-item-card");
        card.remove();
        refreshPayUi();
      });
    });
    el("res-items").querySelectorAll(".js-cancel-item").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const card = btn.closest(".res-item-card");
        if (!current || !window.confirm("¿Cancelar solo esta experiencia? Queda en el historial.")) return;
        try {
          const data = await opsFetch(`/api/ops/reservations/${current.id}/items/${card.getAttribute("data-item-id")}/cancel`, {
            method: "POST",
            json: {}
          });
          if (modalEditing) renderEditor(data.reservation, { inModal: true });
          else renderEditor(data.reservation);
          await loadList();
          window.dispatchEvent(new CustomEvent("ops-reservation-changed"));
        } catch (e) {
          banner(e.message, "error");
        }
      });
    });
    el("res-items").querySelectorAll(".js-start-pickup, .js-start-meet").forEach((node) => {
      node.addEventListener("change", () => {
        const card = node.closest(".res-item-card");
        if (node.classList.contains("js-start-pickup") && node.checked) {
          const meet = card.querySelector(".js-start-meet");
          if (meet) meet.checked = false;
        }
        if (node.classList.contains("js-start-meet") && node.checked) {
          const pickup = card.querySelector(".js-start-pickup");
          if (pickup) pickup.checked = false;
        }
        refreshItemUi(card);
      });
    });
    el("res-items").querySelectorAll(".js-act, .js-adults, .js-children, .js-guide").forEach((node) => {
      node.addEventListener("input", () => refreshPayUi());
      node.addEventListener("change", () => refreshPayUi());
      node.addEventListener("change", () => {
        if (node.classList.contains("js-act")) {
          refreshPublicLinks();
        }
        refreshPayUi();
      });
    });
  }

  async function loadCatalog() {
    const [act, ch, g, p, n] = await Promise.all([
      opsFetch("/api/ops/catalog/activities"),
      opsFetch("/api/ops/catalog/channels"),
      opsFetch("/api/ops/catalog/guides"),
      opsFetch("/api/ops/catalog/providers"),
      opsFetch("/api/ops/catalog/notices")
    ]);
    activities = act.items || [];
    channels = ch.items || [];
    guides = g.items || [];
    providers = p.items || [];
    notices = n.items || [];
    fillSelect(el("res-channel"), channels, "code", (c) => c.name, true);
    if (el("res-channel") && ![...el("res-channel").options].some((o) => o.value === "pending")) {
      const pending = document.createElement("option");
      pending.value = "pending";
      pending.textContent = CHANNEL_PENDING_LABEL;
      el("res-channel").insertBefore(pending, el("res-channel").options[1] || null);
    }
    fillSelect(el("res-activity"), activities, "id", (a) => a.name, true);
    fillSelect(el("res-f-channel"), channels, "id", (c) => c.name, true);
    if (el("res-f-channel")?.options[0]) el("res-f-channel").options[0].textContent = CHANNEL_PENDING_LABEL;
  }

  async function loadResponsibles() {
    const [g, p] = await Promise.all([opsFetch("/api/ops/catalog/guides"), opsFetch("/api/ops/catalog/providers")]);
    guides = g.items || [];
    providers = p.items || [];
  }

  async function loadList() {
    const tbody = el("res-tbody");
    if (!tbody) return;
    tbody.innerHTML = `<tr><td class="admin-empty" colspan="9">Cargando…</td></tr>`;
    try {
      const data = await opsFetch(`/api/ops/reservations?${queryString()}`);
      if (!data.items?.length) {
        tbody.innerHTML = `<tr><td class="admin-empty" colspan="9">No hay reservas con esos filtros.</td></tr>`;
      } else {
        tbody.innerHTML = data.items
          .map((row) => {
            const extra = Number(row.itemCount) > 1 ? ` +${Number(row.itemCount) - 1}` : "";
            const when = [row.requestedDate || dateFromIso(row.requestedStart), toHm(row.requestedTime) || timeFromIso(row.requestedStart)]
              .filter(Boolean)
              .join(" ");
            const pax = row.passengerCount == null ? "—" : String(row.passengerCount);
            return `<tr data-id="${esc(row.id)}" tabindex="0">
              <td><button type="button" class="admin-link-btn js-open">${esc(row.customerName || "Sin nombre")}</button>${row.isIncomplete ? " · incompleta" : ""}</td>
              <td>${esc((row.activityName || "—") + extra)}</td>
              <td>${esc(when || "—")}</td>
              <td>${esc(pax)}</td>
              <td>${esc(LANG[row.language] || row.language || "—")}</td>
              <td>${esc(row.channelName || CHANNEL_PENDING_LABEL)}</td>
              <td>${esc(row.assigneeName || "Pendiente")}</td>
              <td><span class="admin-badge">${esc(BOOKING[row.bookingStatus] || row.bookingStatus)}</span></td>
              <td><span class="admin-badge">${esc(PAYMENT[row.paymentOpsStatus] || row.paymentOpsStatus)}</span></td>
            </tr>`;
          })
          .join("");
        tbody.querySelectorAll("tr[data-id]").forEach((row) => {
          row.addEventListener("click", (ev) => {
            if (ev.target.closest("button") && !ev.target.closest(".js-open")) return;
            openDetail(row.getAttribute("data-id"));
          });
          row.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              openDetail(row.getAttribute("data-id"));
            }
          });
        });
      }
      const pages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 20)));
      el("res-list-meta").textContent = `${data.total || 0} reservas`;
      el("res-page-label").textContent = `Página ${data.page} de ${pages}`;
      el("btn-res-prev").disabled = page <= 1;
      el("btn-res-next").disabled = page >= pages;
    } catch (e) {
      tbody.innerHTML = `<tr><td class="admin-empty" colspan="9">${esc(e.message)}</td></tr>`;
      status(e.message, "error");
    }
  }

  async function openDetail(id, itemId, options) {
    if (el("res-editor") && !el("res-editor").hidden && dirtySeed && snapshot() !== dirtySeed) {
      if (!window.confirm("Hay cambios sin guardar. ¿Cerrar la ficha actual?")) return;
    }
    if (isModalOpen() && modalEditing && dirtySeed && snapshot() !== dirtySeed) {
      if (!window.confirm("Hay cambios sin guardar. ¿Cerrar y descartarlos?")) return;
    }
    try {
      if (!activities.length) await loadCatalog();
      const data = await opsFetch(`/api/ops/reservations/${id}`);
      if (options?.parentDialog) {
        if (!options.parentDialog.open) return;
        const modal = el("res-detail-modal");
        modalParent = { home: modal.parentNode, next: modal.nextSibling, ...options };
        options.parentDialog.append(modal);
        options.inertContent.inert = true;
      }
      current = data.reservation;
      modalFocusItemId = data.reservation.items?.find((i) => i.id === itemId)?.id ||
        data.reservation.items?.find((i) => !i.cancelledAt)?.id || null;
      banner("", "");
      showModalRead(data.reservation);
      if (options?.parentDialog) el("res-modal-title").focus();
    } catch (e) {
      if (modalParent && options?.parentDialog) await closeModal({ force: true });
      if (options?.onError) options.onError(e.message);
      else status(e.message, "error");
    }
  }

  async function saveReservation() {
    if (saving) return;
    const wasCreating = !current;
    const payload = collectPayload();
    if (!validateForm(payload)) {
      banner("Revisá los campos marcados. Los datos ingresados se conservan.", "error");
      return;
    }
    if (role !== "finance") {
      try {
        if (!(await applyCompatibilityChoices(payload))) {
          banner("Los datos ingresados se conservan. Podés continuar editando.", "");
          return;
        }
      } catch (error) {
        banner(error.message, "error");
        return;
      }
    }
    saving = true;
    el("btn-res-save").disabled = true;
    try {
      let data;
      if (current && role === "finance") {
        data = await opsFetch(`/api/ops/reservations/${current.id}`, {
          method: "PATCH",
          json: {
            version: payload.version,
            cashToGuide: payload.cashToGuide,
            collectionPayee: payload.collectionPayee,
            collectionGuideId: payload.collectionGuideId,
            passengerCashDue: payload.passengerCashDue,
            passengerCashCurrency: payload.passengerCashCurrency
          }
        });
      } else {
        payload.assignmentConfirmations = {};
        while (true) {
          try {
            data = await opsFetch(current ? `/api/ops/reservations/${current.id}` : "/api/ops/reservations", {
              method: current ? "PATCH" : "POST", json: payload
            });
            break;
          } catch (e) {
            const index = Number.isInteger(e.itemIndex) ? e.itemIndex : 0;
            const flags = payload.assignmentConfirmations[index] ||= {};
            const name = activities.find((a) => a.id === payload.items[index]?.activityId)?.name || "Experiencia";
            if (e.code === "SHARED_GUIDE_CONFIRM" && !flags.shared) {
              const others = (e.otherReservations || []).join(", ");
              if (!window.confirm(`${name}: ${e.message} Otras reservas: ${others || "sí"}. ¿Aplicar el cambio a toda la salida?`)) return;
              flags.shared = true;
            } else if (e.code === "GUIDE_WARNINGS_CONFIRM" && !flags.warnings) {
              if (!window.confirm(`${name}:\n${(e.warnings || [e.message]).join("\n")}\n\n¿Confirmar esta excepción?`)) return;
              flags.warnings = true;
            } else throw e;
          }
        }
      }
      await loadList();
      window.dispatchEvent(new CustomEvent("ops-reservation-changed"));
      if (wasCreating) {
        resetCreateEditor();
        status("Reserva guardada correctamente", "ok");
      } else if (isModalOpen() || modalEditing) {
        current = data.reservation;
        showModalRead(data.reservation);
        banner("Cambios guardados.", "ok");
      } else {
        current = data.reservation;
        renderEditor(data.reservation);
        banner("Reserva guardada.", "ok");
        status("Reserva guardada.", "ok");
      }
    } catch (e) {
      if (e.code === "DEPARTURE_NO_LONGER_COMPATIBLE") {
        const index = Number.isInteger(e.itemIndex) ? e.itemIndex : 0;
        const name = activities.find((activity) => activity.id === payload.items[index]?.activityId)?.name || "Experiencia";
        banner(`${name}: ${e.message} Los datos ingresados se conservaron; guardá nuevamente para elegir otra salida.`, "error");
      } else {
        banner(e.message, "error");
      }
      status(e.message, "error");
    } finally {
      saving = false;
      el("btn-res-save").disabled = false;
    }
  }

  function bind() {
    if (!el("view-ops-reservations")) return;
    el("btn-res-apply")?.addEventListener("click", () => {
      page = 1;
      loadList();
    });
    el("btn-res-search")?.addEventListener("click", () => {
      page = 1;
      loadList();
    });
    el("res-search")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        page = 1;
        loadList();
      }
    });
    el("btn-res-reset")?.addEventListener("click", () => {
      ["res-from", "res-to", "res-channel", "res-language", "res-activity", "res-booking", "res-payment", "res-assignment", "res-search"].forEach(
        (id) => {
          if (el(id)) el(id).value = "";
        }
      );
      quick.incomplete = quick.pending = quick.unassigned = quick.pendingChannel = false;
      document.querySelectorAll("[data-res-quick]").forEach((b) => b.classList.remove("is-on"));
      page = 1;
      loadList();
    });
    document.querySelectorAll("[data-res-quick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-res-quick");
        const map = { incomplete: "incomplete", pending: "pending", unassigned: "unassigned", pendingChannel: "pendingChannel" };
        quick[map[key]] = !quick[map[key]];
        btn.classList.toggle("is-on", quick[map[key]]);
        page = 1;
        loadList();
      });
    });
    el("btn-res-prev")?.addEventListener("click", () => {
      page = Math.max(1, page - 1);
      loadList();
    });
    el("btn-res-next")?.addEventListener("click", () => {
      page += 1;
      loadList();
    });
    document.querySelectorAll("[data-res-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const next = th.getAttribute("data-res-sort");
        if (sort === next) order = order === "asc" ? "desc" : "asc";
        else sort = next;
        loadList();
      });
    });
    el("btn-res-new")?.addEventListener("click", async () => {
      if (el("res-editor") && !el("res-editor").hidden && dirtySeed && snapshot() !== dirtySeed) {
        if (!window.confirm("Hay cambios sin guardar. ¿Descartarlos?")) return;
      }
      if (isModalOpen() && modalEditing && dirtySeed && snapshot() !== dirtySeed) {
        if (!window.confirm("Hay cambios sin guardar. ¿Descartarlos?")) return;
      }
      if (isModalOpen()) {
        modalEditing = false;
        el("res-detail-modal").hidden = true;
        document.body.style.overflow = "";
      }
      current = null;
      banner("", "");
      status("", "");
      clearFieldErrors();
      try {
        await (activities.length ? loadResponsibles() : loadCatalog());
      } catch (e) {
        status(e.message, "error");
      }
      placeForm(el("res-editor"));
      renderEditor(null);
    });
    el("btn-res-close")?.addEventListener("click", () => {
      if (dirtySeed && snapshot() !== dirtySeed) {
        if (!window.confirm("Hay cambios sin guardar. ¿Cerrar la ficha?")) return;
      }
      el("res-editor").hidden = true;
      current = null;
    });
    el("btn-res-add-item")?.addEventListener("click", () => {
      const wrap = el("res-items");
      wrap.insertAdjacentHTML("beforeend", itemRowHtml({}, wrap.children.length));
      bindItemButtons();
      refreshPayUi();
      refreshPublicLinks();
    });
    el("res-f-channel")?.addEventListener("change", () => {
      refreshPublicLinks();
      refreshPayUi();
    });
    ["res-guide-collect", "res-pay-cash-due", "res-pay-cash-currency"].forEach((id) => {
      el(id)?.addEventListener("input", refreshPayUi);
      el(id)?.addEventListener("change", refreshPayUi);
    });
    el("res-form")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      saveReservation();
    });
    el("btn-res-discard-edit")?.addEventListener("click", () => discardModalEdit());
    el("btn-res-modal-edit")?.addEventListener("click", () => enterModalEdit());
    window.addEventListener("ops-people-changed", () => {
      if (["admin", "operations"].includes(role)) loadResponsibles().catch(() => {});
    });
    document.querySelectorAll("[data-res-modal-close]").forEach((node) => {
      node.addEventListener("click", () => closeModal());
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && isModalOpen()) {
        ev.preventDefault();
        void closeModal();
      }
    });
    el("btn-res-cancel")?.addEventListener("click", async () => {
      if (!current || !window.confirm("¿Cancelar la reserva completa? No se borra el historial.")) return;
      try {
        const data = await opsFetch(`/api/ops/reservations/${current.id}/cancel`, { method: "POST", json: {} });
        current = data.reservation;
        await loadList();
        window.dispatchEvent(new CustomEvent("ops-reservation-changed"));
        if (isModalOpen()) showModalRead(data.reservation);
        else renderEditor(data.reservation);
        banner("Reserva cancelada.", "ok");
      } catch (e) {
        banner(e.message, "error");
      }
    });
    document.querySelectorAll('[data-ops-module="reservations"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!isModalOpen()) resetCreateEditor();
        loadCatalog().then(loadList).catch((e) => status(e.message, "error"));
      });
    });
  }

  bind();
  window.SacramentoOpsReservations = { openDetail };
  window.addEventListener("ops-auth-ready", (ev) => {
    role = ev.detail?.role || "";
    if (!role && isModalOpen()) closeModal({ force: true });
    if (role === "admin" || role === "operations" || role === "finance") {
      if (el("btn-res-new")) el("btn-res-new").hidden = role === "finance";
    }
  });
})();
