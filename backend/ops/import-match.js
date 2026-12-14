export function foldMatchText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[“”"'`´]/g, "")
    .replace(/[—–−]/g, "-")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Longest unique phrase wins. "night walking tour" must not collapse to walking-tour. */
export const EXPERIENCE_ALIASES = {
  "walking-tour": [
    "walking tour barrio historico",
    "historic quarter walking tour",
    "colonia walking tour",
    "walking tour historic district",
    "walking tour historic quarter",
    "tour a pie guiado barrio historico",
    "tour a pie barrio historico",
    "walking tour"
  ],
  "night-walking-tour": [
    "night walking tour",
    "tour nocturno historias secretos y leyendas de colonia",
    "tour nocturno",
    "walking tour nocturno"
  ],
  "private-walking-tour": ["private walking tour", "tour guiado privado", "walking tour privado"],
  "golf-cart-city-tour": ["golf cart", "city tour carrito", "carrito de golf"],
  "bodega-boutique": ["bodega familiar", "visita guiada bodega", "family winery"],
  "experiencia-bodega": ["visita a bodega"],
  "sunset-boat": ["sunset boat"],
  "cabalgata": ["horseback", "horse riding"],
  "food-tour": ["food tour", "tour gastronomico"],
  "s34-gin": ["gin distillery", "destileria", "s34"]
};

function catalogBySlug(catalog) {
  return new Map((catalog || []).map((item) => [item.slug, item]));
}

function builtInAliasSlugs(needle) {
  const hits = [];
  for (const [slug, aliases] of Object.entries(EXPERIENCE_ALIASES)) {
    for (const alias of aliases) {
      const folded = foldMatchText(alias);
      if (!folded) continue;
      if (needle === folded || ` ${needle} `.includes(` ${folded} `)) {
        hits.push({ slug, len: folded.length });
      }
    }
  }
  if (!hits.length) return [];
  const max = Math.max(...hits.map((hit) => hit.len));
  return [...new Set(hits.filter((hit) => hit.len === max).map((hit) => hit.slug))];
}

export function matchCatalog(name, catalog, aliases = {}) {
  if (!name) return undefined;
  const needle = foldMatchText(name);
  if (!needle) return undefined;
  const bySlug = catalogBySlug(catalog);

  const custom = aliases[needle] || aliases[foldMatchText(name)];
  if (custom && bySlug.has(custom)) return bySlug.get(custom);

  const fromAlias = builtInAliasSlugs(needle)
    .map((slug) => bySlug.get(slug))
    .filter(Boolean);
  if (fromAlias.length === 1) return fromAlias[0];
  if (fromAlias.length > 1) {
    return { unmatched: name, candidates: fromAlias.map((item) => item.name) };
  }

  const exact = catalog.filter((item) =>
    foldMatchText(item.name) === needle || foldMatchText(item.slug) === needle
  );
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return { unmatched: name, candidates: exact.map((item) => item.name) };

  const contained = catalog.filter((item) => {
    const folded = foldMatchText(item.name);
    return folded.includes(needle) || needle.includes(folded);
  });
  if (contained.length === 1 && needle.length >= 8) return contained[0];
  if (contained.length > 1) return { unmatched: name, candidates: contained.map((item) => item.name) };

  return { unmatched: name };
}

function personKeys(person) {
  const display = foldMatchText(person.name || person.display_name);
  const first = foldMatchText(person.first_name);
  const last = foldMatchText(person.last_name);
  const full = foldMatchText([person.first_name, person.last_name].filter(Boolean).join(" "));
  const contact = foldMatchText(person.contact_name);
  return [...new Set([display, first, last, full, contact].filter(Boolean))];
}

function stripRolePrefix(name) {
  return String(name || "").replace(/^(guia|guide|proveedor|provider|responsable)\s*[:.\-]?\s*/i, "").trim();
}

export function matchPerson(name, people, aliases = {}) {
  if (!name) return undefined;
  const cleaned = stripRolePrefix(name);
  const needle = foldMatchText(cleaned);
  if (!needle) return undefined;

  const aliased = aliases[needle];
  if (aliased) {
    const [kind, id] = String(aliased).split(":");
    const hit = people.find((person) => String(person.id) === String(id) && person.kind === kind);
    if (hit) return { id: hit.id, name: hit.name, kind: hit.kind };
  }

  const exact = people.filter((person) => personKeys(person).includes(needle));
  const exactDisplay = exact.filter((person) => foldMatchText(person.name || person.display_name) === needle);
  if (exactDisplay.length === 1) {
    return { id: exactDisplay[0].id, name: exactDisplay[0].name, kind: exactDisplay[0].kind };
  }
  if (exact.length === 1) {
    return { id: exact[0].id, name: exact[0].name, kind: exact[0].kind };
  }
  if (exact.length > 1) {
    return { name: cleaned, unmatched: true, reason: "Hay más de un responsable con ese nombre." };
  }

  const firstOnly = people.filter((person) => foldMatchText(person.first_name) === needle);
  if (firstOnly.length === 1) {
    return { id: firstOnly[0].id, name: firstOnly[0].name, kind: firstOnly[0].kind };
  }
  if (firstOnly.length > 1) {
    return { name: cleaned, unmatched: true, reason: `Hay ${firstOnly.length} responsables llamados ${cleaned}.` };
  }

  const given = people.filter((person) => foldMatchText(person.name).split(" ")[0] === needle);
  if (given.length === 1) {
    return { id: given[0].id, name: given[0].name, kind: given[0].kind };
  }
  if (given.length > 1) {
    return { name: cleaned, unmatched: true, reason: `Hay ${given.length} responsables llamados ${cleaned}.` };
  }

  return { name: cleaned, unmatched: true, reason: `No se reconoció a ${cleaned}.` };
}
