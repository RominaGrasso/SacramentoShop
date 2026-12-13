export const ROLE_LABELS = {
  admin: "Administrador",
  operations: "Operaciones",
  finance: "Finanzas",
  guide: "Guía"
};

export function splitPersonName(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!text) return { firstName: "", lastName: "" };
  const idx = text.indexOf(" ");
  if (idx < 0) return { firstName: text, lastName: "" };
  return { firstName: text.slice(0, idx), lastName: text.slice(idx + 1) };
}

export function joinPersonName(firstName, lastName) {
  return [firstName, lastName]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(" ");
}

export function namesFromUserRow(row) {
  const guideName = row.guide_name || row.guide_display_name || null;
  const linkedGuide = Boolean(row.guide_id && guideName);
  let firstName = String(row.first_name || "").trim();
  let lastName = String(row.last_name || "").trim();
  if (linkedGuide) {
    const fromGuide = splitPersonName(guideName);
    firstName = fromGuide.firstName || firstName;
    lastName = fromGuide.lastName || lastName;
  } else if (!firstName && !lastName && row.display_name) {
    const fromDisplay = splitPersonName(row.display_name);
    firstName = fromDisplay.firstName;
    lastName = fromDisplay.lastName;
  }
  const fullName = joinPersonName(firstName, lastName);
  return {
    firstName: firstName || null,
    lastName: lastName || null,
    fullName: fullName || null,
    givenName: firstName || null,
    nameFromGuide: linkedGuide,
    roleLabel: ROLE_LABELS[row.role] || row.role
  };
}
