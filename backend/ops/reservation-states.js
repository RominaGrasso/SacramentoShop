export const BOOKING_STATUSES = [
  "draft",
  "pending_confirmation",
  "confirmed",
  "completed",
  "cancelled",
  "no_show"
];

export const PAYMENT_STATUSES = ["unpaid", "deposit", "paid", "invoiced", "refunded"];

export const ASSIGNMENT_STATUSES = ["unassigned", "pending", "assigned", "in_progress", "completed"];

export const ITEM_ASSIGNMENT_STATUSES = [...ASSIGNMENT_STATUSES, "cancelled"];

export const ITEM_OPS_STATUSES = [
  "pending_confirmation",
  "confirmed",
  "completed",
  "no_show",
  "cancelled",
  "pending_review"
];

export const ITEM_OPS_LABELS = {
  pending_confirmation: "Pendiente",
  confirmed: "Confirmada",
  completed: "Realizada",
  no_show: "No show",
  cancelled: "Cancelada",
  pending_review: "Pendiente de revisión"
};

export const ITEM_OPS_COLORS = {
  pending_confirmation: { name: "Amarillo", hex: "#F4E3A3" },
  confirmed: { name: "Celeste institucional", hex: "#66A6E6" },
  completed: { name: "Verde", hex: "#A8D5B5" },
  no_show: { name: "Naranja", hex: "#F0C7A0" },
  cancelled: { name: "Rojo", hex: "#E8A0A0" },
  pending_review: { name: "Violeta", hex: "#C9B6E4" }
};

const OPS_TRANSITIONS = {
  pending_confirmation: ["confirmed", "completed", "no_show", "cancelled", "pending_review"],
  confirmed: ["pending_confirmation", "completed", "no_show", "cancelled", "pending_review"],
  completed: ["confirmed", "no_show", "pending_confirmation", "pending_review", "cancelled"],
  no_show: ["confirmed", "completed", "pending_confirmation", "pending_review", "cancelled"],
  cancelled: ["pending_confirmation", "confirmed", "completed", "no_show", "pending_review"],
  pending_review: ["completed", "no_show", "cancelled", "confirmed", "pending_confirmation"]
};

export const GUIDE_OPS_STATUSES = ["completed", "no_show"];

export const BOOKING_LABELS = {
  draft: "Borrador",
  pending_confirmation: "Pendiente de confirmación",
  confirmed: "Confirmada",
  completed: "Realizada",
  cancelled: "Cancelada",
  no_show: "No-show"
};

export const PAYMENT_LABELS = {
  unpaid: "Pendiente de pago",
  deposit: "Seña",
  paid: "Pagada",
  invoiced: "Facturada",
  refunded: "Reembolsada"
};

export const ASSIGNMENT_LABELS = {
  unassigned: "Sin asignación",
  pending: "Pendiente de asignación",
  assigned: "Asignada",
  in_progress: "En curso",
  completed: "Realizada",
  cancelled: "Cancelada"
};

const BOOKING_TRANSITIONS = {
  draft: ["pending_confirmation", "confirmed", "cancelled"],
  pending_confirmation: ["draft", "confirmed", "cancelled"],
  confirmed: ["pending_confirmation", "completed", "cancelled", "no_show"],
  completed: ["confirmed"],
  cancelled: ["draft"],
  no_show: ["confirmed"]
};

const PAYMENT_TRANSITIONS = {
  unpaid: ["deposit", "paid", "invoiced"],
  deposit: ["unpaid", "paid", "invoiced", "refunded"],
  paid: ["invoiced", "refunded", "deposit"],
  invoiced: ["paid", "refunded"],
  refunded: []
};

const ASSIGNMENT_TRANSITIONS = {
  unassigned: ["pending", "assigned"],
  pending: ["unassigned", "assigned"],
  assigned: ["unassigned", "pending", "in_progress", "completed"],
  in_progress: ["assigned", "completed"],
  completed: ["assigned"],
  cancelled: ["unassigned"]
};

export function assertTransition(kind, from, to) {
  if (from === to) return;
  const map =
    kind === "booking"
      ? BOOKING_TRANSITIONS
      : kind === "payment"
        ? PAYMENT_TRANSITIONS
        : kind === "ops"
          ? OPS_TRANSITIONS
          : ASSIGNMENT_TRANSITIONS;
  const allowed = map[from] || [];
  if (!allowed.includes(to)) {
    throw Object.assign(new Error("Transición de estado no permitida."), { statusCode: 409 });
  }
}

export function deriveAssignment(items) {
  const live = (items || []).filter((item) => !item.cancelled_at && item.assignment_ops_status !== "cancelled");
  if (!live.length) return "unassigned";
  const statuses = new Set(live.map((item) => item.assignment_ops_status || "unassigned"));
  if (statuses.size === 1) return [...statuses][0];
  if (statuses.has("in_progress")) return "in_progress";
  if (statuses.has("assigned") || statuses.has("completed")) return "assigned";
  if (statuses.has("pending")) return "pending";
  return "unassigned";
}

export const FINANCE_FIELDS = new Set([
  "currency",
  "saleAmount",
  "discountAmount",
  "commissionAmount",
  "costAmount",
  "collectedAmount",
  "paymentOpsStatus",
  "cashToGuide",
  "collectionNotes",
  "collectionGuideId",
  "passengerCashDue",
  "passengerCashCurrency",
  "collectionPayee",
  "collectionGuideId",
  "items"
]);

export const FINANCE_ITEM_FIELDS = new Set([
  "pricingKind",
  "unitAmount",
  "discountAmount",
  "saleAmount",
  "costAmount",
  "commissionAmount",
  "currency"
]);
