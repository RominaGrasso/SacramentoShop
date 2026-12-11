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
  const PAYEE = {
    guide: "Guía asignado",
    provider: "Proveedor",
    sacramento: "Sacramento Adventures",
    undecided: "Por definir"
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
  let modalFocusItemId = null;
  const quick = { incomplete: false, pending: false, unassigned: false };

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
    const headers = api().apiHeaders
      ? api().apiHeaders(options?.json ? { "Content-Type": "application/json" } : {})
      : { "Content-Type": "application/json" };
    const res = await fetch(`${base}${path}`, {
      credentials: "include",
      method: options?.method || "GET",
      headers,
      body: options?.json ? JSON.stringify(options.json) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Error ${res.status}`);
      err.status = res.status;
      err.code = data.code;
      err.field = data.field;
      err.otherReservations = data.otherReservations;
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

  function cents(value) {
    const parsed = parseMoneyInput(value);
    if (!parsed.ok || parsed.value == null) return null;
    const [w, f = "00"] = parsed.value.split(".");
    return Number(w) * 100 + Number((f + "00").slice(0, 2));
  }

  function fromCents(n) {
    if (n == null) return "";
    return `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;
  }

  function itemSaleCents(item) {
    const unit = cents(item.unitAmount);
    const disc = cents(item.discountAmount) || 0;
    if (unit == null) return null;
    if (item.pricingKind === "fixed") return unit - disc;
    const pax = (item.adultCount || 0) + (item.childCount || 0);
    if (!item.adultCount && !item.childCount && item.adultCount !== 0) return null;
    return unit * pax - disc;
  }

  function paidUiFromStatus(status) {
    if (status === "paid" || status === "invoiced") return "yes";
    return "no";
  }
  function statusFromPaidUi(ui, currentStatus) {
    if (ui === "yes") return currentStatus === "invoiced" ? "invoiced" : "paid";
    if (currentStatus === "deposit" || currentStatus === "refunded") return currentStatus;
    return "unpaid";
  }

  function guideOptions(selected) {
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
    return opts.join("");
  }

  function itemRowHtml(item, idx) {
    const id = item?.id || "";
    const act = item?.activityId || activities[0]?.id || "";
    const kind = item?.pricingKind || activities.find((a) => a.id === act)?.pricingKind || "";
    const priceLabel = kind === "fixed" ? "Precio total del grupo" : "Precio por persona";
    const date = String(item?.requestedDate || (item?.requestedStart ? String(item.requestedStart).slice(0, 10) : "")).slice(
      0,
      10
    );
    const time = toHm(item?.requestedTime) || timeFromIso(item?.requestedStart);
    const cur = item?.currency || "USD";
    const showCost =
      String(item?.guideAssignment || "").startsWith("provider") || Boolean(item?.costAmount);
    const startKind = item?.startLocationKind || (item?.pickupPoint ? "pickup" : item?.meetingPoint ? "meeting" : "unset");
    const pickupOn = startKind === "pickup";
    const meetOn = startKind === "meeting";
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
        <div><label>Responsable</label><select class="js-guide">${guideOptions(item?.guideAssignment)}</select></div>
        <div><label>Moneda</label><select class="js-currency"><option value="USD"${cur === "USD" ? " selected" : ""}>USD</option><option value="UYU"${cur === "UYU" ? " selected" : ""}>UYU</option></select></div>
        <div><label>Tipo de precio</label><select class="js-price-kind"><option value="">Pendiente</option><option value="per_person"${kind === "per_person" ? " selected" : ""}>Por persona</option><option value="fixed"${kind === "fixed" ? " selected" : ""}>Precio fijo por grupo</option></select></div>
        <div><label class="js-price-label">${priceLabel}</label><div class="res-money"><input class="js-unit" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(item?.unitAmount || "")}"/><span class="js-cur">${esc(cur)}</span></div><p class="res-field-error"></p></div>
        <div class="js-cost-wrap"${showCost ? "" : " hidden"}><label>Costo</label><div class="res-money"><input class="js-cost" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(item?.costAmount || "")}"/><span class="js-cur">${esc(cur)}</span></div><p class="res-field-error"></p></div>
        <div><label>Total</label><input class="js-total" type="text" readonly="" value=""/></div>
      </div>
    </div>`;
  }

  function isWebChannel() {
    const selected = el("res-f-channel")?.value;
    return channels.find((c) => c.id === selected)?.code === "web";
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
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function timeFromIso(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function applyFinanceLock(root) {
    const finance = role === "finance";
    if (!root) return;
    root.querySelectorAll("input, select, textarea, button").forEach((node) => {
      if (node.id === "btn-res-close" || node.id === "btn-res-save") return;
      const financial = /res-pay-|js-unit|js-cost|js-price-kind|js-currency|js-price-label/.test(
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
    const requestedStart = date && time ? new Date(`${date}T${time}:00`).toISOString() : undefined;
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
      pricingKind: card.querySelector(".js-price-kind")?.value || undefined,
      unitAmount: card.querySelector(".js-unit")?.value || undefined,
      costAmount: card.querySelector(".js-cost")?.value || undefined,
      guideAssignment: card.querySelector(".js-guide")?.value || "pending",
      currency: card.querySelector(".js-currency")?.value || "USD"
    };
  }

  function refreshItemUi(card) {
    const kind = card.querySelector(".js-price-kind")?.value;
    const label = card.querySelector(".js-price-label");
    if (label) label.textContent = kind === "fixed" ? "Precio total del grupo" : "Precio por persona";
    const cur = card.querySelector(".js-currency")?.value || "USD";
    card.querySelectorAll(".js-cur").forEach((n) => {
      n.textContent = cur;
    });
    const costWrap = card.querySelector(".js-cost-wrap");
    if (costWrap) {
      const guide = card.querySelector(".js-guide")?.value || "";
      const hasCost = Boolean(card.querySelector(".js-cost")?.value);
      costWrap.hidden = !guide.startsWith("provider") && !hasCost;
    }
    const pickupOn = card.querySelector(".js-start-pickup")?.checked;
    const meetOn = card.querySelector(".js-start-meet")?.checked;
    const pick = card.querySelector(".js-pick");
    const meetHelp = card.querySelector(".js-meet-help");
    if (pick) pick.hidden = !pickupOn;
    if (meetHelp) meetHelp.hidden = !meetOn;
    const total = itemSaleCents(readItemCard(card));
    const totalEl = card.querySelector(".js-total");
    if (totalEl) totalEl.value = total == null ? "—" : `${cur} ${fromCents(total)}`;
  }

  function refreshPayUi() {
    const payload = collectPayload();
    const sale = payload.items.reduce((sum, item) => {
      const c = itemSaleCents(item);
      return c == null || sum == null ? null : sum + c;
    }, 0);
    const collected = current?.collectedAmount != null ? cents(current.collectedAmount) : null;
    const cur = payload.items[0]?.currency || current?.currency || "USD";
    const paid = el("res-pay-paid")?.value;
    const payee = el("res-pay-payee")?.value || "undecided";
    let balance = null;
    if (sale != null && collected != null) balance = Math.max(0, sale - collected);
    else if (sale != null) balance = sale;
    const pendingLabel = balance == null ? "pendiente desconocido" : `${cur} ${fromCents(balance)}`;
    const whoWrap = el("res-pay-who-wrap");
    if (whoWrap) whoWrap.hidden = paid === "yes";
    const amountWrap = el("res-pay-amount-wrap");
    if (amountWrap) amountWrap.hidden = paid === "yes" || !payee.startsWith("guide:");
    const hint = el("res-pay-hint");
    const cashDue = el("res-pay-cash-due")?.value;
    const cashCur = el("res-pay-cash-currency")?.value || cur;
    if (hint) {
      if (paid === "yes") hint.textContent = "La reserva está pagada. Nadie debe cobrar al pasajero.";
      else if (payee.startsWith("guide:")) {
        hint.textContent = cashDue
          ? `El guía asignado debe cobrar ${cashCur} ${cashDue} al pasajero.`
          : "Indicá el importe que el guía debe cobrar. No se completa con el precio de venta.";
      } else if (payee === "provider") hint.textContent = `El proveedor cobra al pasajero. Saldo comercial (solo Administración): ${pendingLabel}.`;
      else if (payee === "sacramento") hint.textContent = `El pasajero paga a Sacramento Adventures. El guía no debe cobrar. Saldo comercial: ${pendingLabel}.`;
      else hint.textContent = `Cobro por definir. Saldo comercial: ${pendingLabel}.`;
    }
    document.querySelectorAll("#res-items .res-item-card").forEach(refreshItemUi);
    fillPayeeOptions();
  }

  function fillPayeeOptions() {
    const select = el("res-pay-payee");
    if (!select) return;
    const prev = select.value;
    const guides = [];
    let hasProvider = false;
    document.querySelectorAll("#res-items .js-guide").forEach((g) => {
      if (String(g.value).startsWith("provider")) hasProvider = true;
      if (g.value && g.value !== "pending" && g.value !== "none" && !String(g.value).startsWith("provider")) {
        const name = g.options[g.selectedIndex]?.textContent;
        if (!guides.some((a) => a.id === g.value)) guides.push({ id: g.value, name });
      }
    });
    const opts = [`<option value="undecided">Por definir</option>`, `<option value="sacramento">Sacramento Adventures</option>`];
    if (hasProvider) opts.push(`<option value="provider">Proveedor</option>`);
    if (guides.length === 1) {
      opts.push(`<option value="guide:${esc(guides[0].id)}">Guía asignado</option>`);
    } else {
      guides.forEach((g) => {
        opts.push(`<option value="guide:${esc(g.id)}">Guía — ${esc(g.name)}</option>`);
      });
    }
    select.innerHTML = opts.join("");
    if ([...select.options].some((o) => o.value === prev)) select.value = prev;
  }

  function readPayee() {
    const v = el("res-pay-payee")?.value || "undecided";
    if (v.startsWith("guide:")) {
      return { collectionPayee: "guide", collectionGuideId: v.slice(6), cashToGuide: "yes" };
    }
    if (v === "provider") return { collectionPayee: "provider", collectionGuideId: null, cashToGuide: "no" };
    if (v === "sacramento") return { collectionPayee: "sacramento", collectionGuideId: null, cashToGuide: "no" };
    return { collectionPayee: "undecided", collectionGuideId: null, cashToGuide: "undecided" };
  }

  function payeeValueFromReservation(reservation) {
    if (!reservation) return "undecided";
    if (reservation.collectionPayee === "guide" && reservation.collectionGuideId) {
      return `guide:${reservation.collectionGuideId}`;
    }
    if (reservation.collectionPayee === "provider") return "provider";
    if (reservation.collectionPayee === "sacramento") return "sacramento";
    if (reservation.cashToGuide === "yes" && reservation.collectionGuideId) return `guide:${reservation.collectionGuideId}`;
    if (reservation.cashToGuide === "no") return "sacramento";
    return reservation.collectionPayee || "undecided";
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
        ${detailPair("Responsable", responsibleLabel(item), { pending: true })}
        ${start ? detailPair(item.startLocationKind === "meeting" ? "Punto de encuentro" : "Lugar de recogida", start) : ""}
        ${detailPair("Estado operativo", ops)}
      </dl>
      ${
        url
          ? `<p class="res-public-link-wrap"><a class="res-public-link" href="${esc(url)}" rel="noopener noreferrer" target="_blank">Ver experiencia en la web <span aria-hidden="true">↗</span></a></p>`
          : ""
      }
      ${notice ? `<p class="ops-notice-banner">${esc(notice)}</p>` : ""}
    </article>`;
  }

  function financeHtml(reservation) {
    const items = (reservation.items || []).filter((i) => !i.cancelledAt);
    const payee =
      reservation.collectionPayee === "guide" && reservation.collectionGuideId
        ? `Guía — ${guides.find((g) => g.id === reservation.collectionGuideId)?.name || "asignado"}`
        : PAYEE[reservation.collectionPayee] || null;
    const paid = reservation.paymentOpsStatus === "paid" || reservation.paymentOpsStatus === "invoiced";
    let body = items
      .map((item) => {
        const cost = defined(item.costAmount) ? `${item.currency || reservation.currency} ${item.costAmount}` : "";
        return `<dl class="res-detail-grid">
          ${detailPair("Experiencia", item.activityName)}
          ${detailPair("Precio", defined(item.unitAmount) ? `${item.currency || ""} ${item.unitAmount}` : "", { pending: true })}
          ${detailPair("Moneda", item.currency || reservation.currency)}
          ${detailPair("Importe total", defined(item.saleAmount) ? `${item.currency || ""} ${item.saleAmount}` : "", { pending: true })}
          ${cost ? detailPair("Costo", cost) : ""}
        </dl>`;
      })
      .join("");
    body += `<dl class="res-detail-grid">
      ${detailPair("Estado del pago", PAYMENT[reservation.paymentOpsStatus] || reservation.paymentOpsStatus, { pending: true })}
      ${!paid && payee ? detailPair("Responsable del cobro", payee) : ""}
      ${
        !paid && reservation.collectionPayee === "guide" && defined(reservation.passengerCashDue)
          ? detailPair("Importe a cobrar al pasajero", `${reservation.passengerCashCurrency || reservation.currency} ${reservation.passengerCashDue}`)
          : ""
      }
    </dl>`;
    return `<section class="res-detail-block"><h4>Información económica</h4>${body}</section>`;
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
    if (ch) ch.textContent = reservation.channelName || "Por definir";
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

  function enterModalEdit() {
    if (!current) return;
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
    if (!payload.channelId) {
      setError(el("res-f-channel"), "Elegí un canal.");
      errors.push(el("res-f-channel"));
    }
    payload.items.forEach((item, idx) => {
      const card = document.querySelectorAll("#res-items .res-item-card")[idx];
      if (!item.activityId) {
        setError(card.querySelector(".js-act"), "Elegí una experiencia.");
        errors.push(card.querySelector(".js-act"));
      }
      ["unitAmount", "costAmount"].forEach((key) => {
        const cls = key === "unitAmount" ? ".js-unit" : ".js-cost";
        const node = card.querySelector(cls);
        const parsed = parseMoneyInput(item[key]);
        if (node && !parsed.ok) {
          setError(node, "Importe inválido. Usá números, no texto.");
          errors.push(node);
        }
      });
    });
    const parsedCash = parseMoneyInput(payload.passengerCashDue);
    if (el("res-pay-cash-due") && el("res-pay-cash-due").value && !parsedCash.ok) {
      setError(el("res-pay-cash-due"), "Importe inválido.");
      errors.push(el("res-pay-cash-due"));
    }
    if (payload.paymentOpsStatus !== "paid") {
      const unique = new Set(
        payload.items.map((i) => i.guideAssignment).filter((g) => g && g !== "pending" && g !== "none")
      );
      if (unique.size > 1 && payload.collectionPayee === "undecided") {
        setError(el("res-pay-payee"), "Hay más de un asignado. Elegí un solo responsable del cobro.");
        errors.push(el("res-pay-payee"));
      }
    }
    if (errors[0]) errors[0].scrollIntoView({ block: "center", behavior: "instant" });
    return errors.length === 0;
  }

  function collectPayload() {
    const items = [...document.querySelectorAll("#res-items .res-item-card")].map(readItemCard);
    const payee = readPayee();
    const paidUi = el("res-pay-paid")?.value;
    return {
      version: current?.version,
      channelId: el("res-f-channel").value,
      bookingStatus: el("res-f-booking").value,
      paymentOpsStatus: statusFromPaidUi(paidUi, current?.paymentOpsStatus),
      currency: items[0]?.currency || current?.currency || "USD",
      cashToGuide: payee.cashToGuide,
      collectionPayee: payee.collectionPayee,
      collectionGuideId: payee.collectionGuideId,
      passengerCashDue: el("res-pay-cash-due")?.value || undefined,
      passengerCashCurrency: el("res-pay-cash-currency")?.value || undefined,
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
    fillSelect(el("res-f-channel"), channels, "id", (c) => c.name, false);
    if (reservation?.channelId && ![...el("res-f-channel").options].some((o) => o.value === reservation.channelId)) {
      const opt = document.createElement("option");
      opt.value = reservation.channelId;
      opt.textContent = reservation.channelName || reservation.channelCode || "Canal histórico";
      el("res-f-channel").appendChild(opt);
    }
    if (reservation) {
      el("res-f-channel").value = reservation.channelId;
      el("res-f-booking").value = reservation.bookingStatus;
      el("res-pay-paid").value = paidUiFromStatus(reservation.paymentOpsStatus);
      if (el("res-pay-cash-due")) el("res-pay-cash-due").value = reservation.passengerCashDue || "";
      if (el("res-pay-cash-currency")) el("res-pay-cash-currency").value = reservation.passengerCashCurrency || reservation.currency || "USD";
      el("res-c-first").value = reservation.customer?.firstName || "";
      el("res-c-last").value = reservation.customer?.lastName || "";
      el("res-c-phone").value = reservation.customer?.phone || "";
      el("res-c-email").value = reservation.customer?.email || "";
    } else {
      el("res-form").reset();
      el("res-f-booking").value = "draft";
      el("res-pay-paid").value = "no";
      if (el("res-pay-cash-due")) el("res-pay-cash-due").value = "";
      if (el("res-pay-cash-currency")) el("res-pay-cash-currency").value = "USD";
      if (channels[0]) el("res-f-channel").value = channels[0].id;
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
    fillPayeeOptions();
    if (el("res-pay-payee")) el("res-pay-payee").value = payeeValueFromReservation(reservation);
    const hist = el("res-history");
    hist.innerHTML =
      (reservation?.history || [])
        .map((h) => `<p><strong>${esc(h.type)}</strong> · ${esc(h.at)} · ${esc(h.actor || "sistema")}</p>`)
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
    el("res-items").querySelectorAll(".js-act, .js-price-kind, .js-adults, .js-children, .js-unit, .js-guide, .js-currency").forEach((node) => {
      node.addEventListener("input", () => refreshPayUi());
      node.addEventListener("change", () => refreshPayUi());
      node.addEventListener("change", () => {
        if (node.classList.contains("js-act")) {
          const act = activities.find((a) => a.id === node.value);
          const card = node.closest(".res-item-card");
          if (act?.pricingKind && card.querySelector(".js-price-kind")) card.querySelector(".js-price-kind").value = act.pricingKind;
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
    fillSelect(el("res-activity"), activities, "id", (a) => a.name, true);
    fillSelect(el("res-f-channel"), channels, "id", (c) => c.name, false);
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
              <td>${esc(row.channelName)}</td>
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

  async function openDetail(id, itemId) {
    if (el("res-editor") && !el("res-editor").hidden && dirtySeed && snapshot() !== dirtySeed) {
      if (!window.confirm("Hay cambios sin guardar. ¿Cerrar la ficha actual?")) return;
    }
    if (isModalOpen() && modalEditing && dirtySeed && snapshot() !== dirtySeed) {
      if (!window.confirm("Hay cambios sin guardar. ¿Cerrar y descartarlos?")) return;
    }
    try {
      if (!activities.length) await loadCatalog();
      const data = await opsFetch(`/api/ops/reservations/${id}`);
      current = data.reservation;
      modalFocusItemId = data.reservation.items?.find((i) => i.id === itemId)?.id ||
        data.reservation.items?.find((i) => !i.cancelledAt)?.id || null;
      banner("", "");
      showModalRead(data.reservation);
    } catch (e) {
      status(e.message, "error");
    }
  }

  async function saveReservation(confirmSharedGuide) {
    if (saving) return;
    const payload = collectPayload();
    payload.confirmSharedGuide = Boolean(confirmSharedGuide);
    if (!validateForm(payload)) {
      banner("Revisá los campos marcados. Los datos ingresados se conservan.", "error");
      return;
    }
    saving = true;
    el("btn-res-save").disabled = true;
    try {
      let data;
      if (!current) {
        data = await opsFetch("/api/ops/reservations", { method: "POST", json: payload });
      } else if (role === "finance") {
        data = await opsFetch(`/api/ops/reservations/${current.id}`, {
          method: "PATCH",
          json: {
            version: payload.version,
            paymentOpsStatus: payload.paymentOpsStatus,
            currency: payload.currency,
            cashToGuide: payload.cashToGuide,
            collectionPayee: payload.collectionPayee,
            collectionGuideId: payload.collectionGuideId,
            passengerCashDue: payload.passengerCashDue,
            passengerCashCurrency: payload.passengerCashCurrency
          }
        });
      } else {
        const header = { ...payload };
        delete header.items;
        for (const item of payload.items) {
          const itemBody = { ...item, confirmSharedGuide: payload.confirmSharedGuide };
          if (item.id) {
            data = await opsFetch(`/api/ops/reservations/${current.id}/items/${item.id}`, { method: "PATCH", json: itemBody });
          } else {
            data = await opsFetch(`/api/ops/reservations/${current.id}/items`, { method: "POST", json: itemBody });
          }
        }
        header.version = data?.reservation?.version ?? payload.version;
        data = await opsFetch(`/api/ops/reservations/${current.id}`, { method: "PATCH", json: header });
      }
      current = data.reservation;
      await loadList();
      window.dispatchEvent(new CustomEvent("ops-reservation-changed"));
      if (isModalOpen() || modalEditing) {
        showModalRead(data.reservation);
        banner("Cambios guardados.", "ok");
      } else {
        renderEditor(data.reservation);
        banner("Reserva guardada.", "ok");
      }
      status("Reserva guardada.", "ok");
    } catch (e) {
      if (e.code === "SHARED_GUIDE_CONFIRM") {
        const others = (e.otherReservations || []).join(", ");
        if (window.confirm(`${e.message} Otras reservas: ${others || "sí"}. ¿Aplicar el mismo guía a toda la salida?`)) {
          saving = false;
          el("btn-res-save").disabled = false;
          return saveReservation(true);
        }
      }
      banner(e.message, "error");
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
      quick.incomplete = quick.pending = quick.unassigned = false;
      document.querySelectorAll("[data-res-quick]").forEach((b) => b.classList.remove("is-on"));
      page = 1;
      loadList();
    });
    document.querySelectorAll("[data-res-quick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-res-quick");
        const map = { incomplete: "incomplete", pending: "pending", unassigned: "unassigned" };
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
      if (!activities.length || !guides.length) {
        try {
          await loadCatalog();
        } catch (e) {
          status(e.message, "error");
        }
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
    el("res-f-channel")?.addEventListener("change", refreshPublicLinks);
    ["res-pay-paid", "res-pay-payee", "res-pay-cash-due", "res-pay-cash-currency"].forEach((id) => {
      el(id)?.addEventListener("input", refreshPayUi);
      el(id)?.addEventListener("change", refreshPayUi);
    });
    el("res-form")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      saveReservation(false);
    });
    el("btn-res-discard-edit")?.addEventListener("click", () => discardModalEdit());
    el("btn-res-modal-edit")?.addEventListener("click", () => enterModalEdit());
    document.querySelectorAll("[data-res-modal-close]").forEach((node) => {
      node.addEventListener("click", () => closeModal());
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && isModalOpen()) closeModal();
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
