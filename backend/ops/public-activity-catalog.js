/** Public-web experiences for ops. Spanish names. Lodging pages are excluded. */

import { canonicalUrl, pages } from "../../scripts/i18n-catalog.mjs";

const I18N_PAGE_BY_ID = new Map(pages.map((page) => [page.id, page]));

/** Ops slug → i18n page id (HTML file in Actividades/, not the ops slug). */
export const OPS_SLUG_TO_I18N_PAGE_ID = {
  "walking-tour": "walkingtour",
  "night-walking-tour": "night-walkingtour",
  "private-walking-tour": "private-walkingtour",
  "golf-cart-city-tour": "golfcart",
  "montevideo-ciudad-vieja": "montevideo-ciudad-vieja",
  "montevideo-city-tour": "montevideo-city-tour",
  "asado-montevideo": "asado-experience-montevideo",
  "fullday-punta": "fullday-punta",
  "fullday-colonia": "fullday-colonia",
  "sunset-boat": "sunset-boat",
  cabalgata: "cabal",
  "las-liebres-cabalgata": "lasliebres",
  "bodega-boutique": "bodega-boutique",
  "experiencia-bodega": "experiencia-bodega",
  vinos: "vinos",
  kayak: "kayak",
  candombe: "candombe",
  mate: "mate",
  "colonia-wellness": "colonia-wellness",
  "lasliebres-dining": "lasliebres-dining",
  "plaza-anita": "plaza1",
  "traslado-plaza-letras": "traslado-plaza-letras",
  quinton: "quinton",
  chivito: "chivito",
  "asado-boat": "asado-boat",
  "food-tour": "food1",
  "walking-charco": "walking-charco",
  "walking-asado": "walking-asado",
  "barbot-tour": "barbot",
  "barbot-brewpub": "barbot-brewpub",
  bruma: "bruma",
  "golden-mile": "golden-mile",
  "historic-lasliebres": "historic-lasliebres",
  bike: "bike",
  legado: "legado",
  sio: "sio",
  romantic: "romantic",
  "s34-gin": "s34-gin"
};

export function publicExperienceUrlEs(opsSlug) {
  const pageId = OPS_SLUG_TO_I18N_PAGE_ID[opsSlug];
  const page = pageId ? I18N_PAGE_BY_ID.get(pageId) : null;
  if (!page || page.kind !== "experience") return null;
  return canonicalUrl(page, "es");
}

export const PUBLIC_ACTIVITY_CATALOG = [
  { slug: "walking-tour", name: "Tour a pie guiado — Barrio Histórico", kind: "regular", duration: 120, pricingKind: "per_person" },
  { slug: "night-walking-tour", name: "Tour Nocturno: Historias, Secretos y Leyendas de Colonia", kind: "regular", duration: 90, pricingKind: "per_person" },
  { slug: "private-walking-tour", name: "Tour guiado privado por el Barrio Histórico", kind: "private", duration: 120, pricingKind: "fixed" },
  { slug: "golf-cart-city-tour", name: "City Tour privado en carrito de golf", kind: "private", duration: 150, pricingKind: "fixed" },
  { slug: "montevideo-ciudad-vieja", name: "Tour a pie por la Ciudad Vieja de Montevideo", kind: "regular", duration: 150, pricingKind: "per_person" },
  { slug: "montevideo-city-tour", name: "City Tour Montevideo", kind: "regular", duration: 240, pricingKind: "per_person" },
  { slug: "asado-montevideo", name: "Experiencia de asado en Montevideo", kind: "private", duration: 240, pricingKind: "fixed" },
  { slug: "fullday-punta", name: "Día completo en Punta del Este", kind: "private", duration: 480, pricingKind: "fixed" },
  { slug: "fullday-colonia", name: "Día completo en Colonia", kind: "private", duration: 480, pricingKind: "fixed" },
  { slug: "sunset-boat", name: "Experiencia Sunset Boat", kind: "provider_managed", duration: 120, pricingKind: "per_person" },
  { slug: "cabalgata", name: "Cabalgata", kind: "provider_managed", duration: 120, pricingKind: "per_person" },
  { slug: "las-liebres-cabalgata", name: "Cabalgata en Las Liebres", kind: "provider_managed", duration: 180, pricingKind: "per_person" },
  { slug: "bodega-boutique", name: "Bodega familiar: visita guiada", kind: "provider_managed", duration: 180, pricingKind: "per_person" },
  { slug: "experiencia-bodega", name: "Visita a bodega", kind: "provider_managed", duration: 180, pricingKind: "per_person" },
  { slug: "vinos", name: "Degustación de vinos", kind: "provider_managed", duration: 90, pricingKind: "per_person" },
  { slug: "kayak", name: "Kayak", kind: "provider_managed", duration: 90, pricingKind: "per_person" },
  { slug: "candombe", name: "Candombe", kind: "regular", duration: 90, pricingKind: "per_person" },
  { slug: "mate", name: "Experiencia de mate", kind: "regular", duration: 60, pricingKind: "per_person" },
  { slug: "colonia-wellness", name: "Colonia Wellness: Hierbas, Naturaleza y Bienestar", kind: "regular", duration: 180, pricingKind: "per_person" },
  { slug: "lasliebres-dining", name: "Experiencia gastronómica en Las Liebres", kind: "provider_managed", duration: 180, pricingKind: "per_person" },
  { slug: "plaza-anita", name: "Plaza de Toros y Letras de Colonia", kind: "private", duration: 90, pricingKind: "fixed" },
  { slug: "traslado-plaza-letras", name: "Traslado · Plaza de Toros y Letras de Colonia", kind: "private", duration: 90, pricingKind: "fixed" },
  { slug: "quinton", name: "Quinto", kind: "provider_managed", duration: 120, pricingKind: "per_person" },
  { slug: "chivito", name: "Experiencia de chivito", kind: "provider_managed", duration: 90, pricingKind: "per_person" },
  { slug: "asado-boat", name: "Experiencia de Asado (BBQ) y Tour en Barco", kind: "provider_managed", duration: 180, pricingKind: "per_person" },
  { slug: "food-tour", name: "Tour gastronómico", kind: "regular", duration: 150, pricingKind: "per_person" },
  { slug: "walking-charco", name: "Caminata al Charco", kind: "regular", duration: 120, pricingKind: "per_person" },
  { slug: "walking-asado", name: "Tour a pie y asado", kind: "regular", duration: 180, pricingKind: "per_person" },
  { slug: "barbot-tour", name: "Tour guiado por fábrica de cerveza artesanal", kind: "regular", duration: 90, pricingKind: "per_person" },
  { slug: "barbot-brewpub", name: "Cervecería artesanal local · cerveza premiada", kind: "provider_managed", duration: 90, pricingKind: "per_person" },
  { slug: "bruma", name: "Menú completo en Casco Histórico", kind: "provider_managed", duration: 120, pricingKind: "per_person" },
  { slug: "golden-mile", name: "Tour de bares en Colonia", kind: "regular", duration: 150, pricingKind: "per_person" },
  { slug: "historic-lasliebres", name: "Barrio Histórico y Las Liebres", kind: "regular", duration: 240, pricingKind: "per_person" },
  { slug: "bike", name: "Tour en bicicleta", kind: "regular", duration: 120, pricingKind: "per_person" },
  { slug: "legado", name: "Legado", kind: "provider_managed", duration: 90, pricingKind: "per_person" },
  { slug: "sio", name: "Sio", kind: "provider_managed", duration: 90, pricingKind: "per_person" },
  { slug: "romantic", name: "Experiencia romántica", kind: "private", duration: 120, pricingKind: "fixed" },
  { slug: "s34-gin", name: "Experiencia en destilería artesanal de gin", kind: "provider_managed", duration: 90, pricingKind: "per_person" }
];

export const EXCLUDED_PUBLIC_PAGES = [
  { slug: "hotel-royal", reason: "Alojamiento, no experiencia operativa de reserva." },
  { slug: "hotel-radisson", reason: "Alojamiento, no experiencia operativa de reserva." },
  { slug: "hotel-sheraton", reason: "Alojamiento, no experiencia operativa de reserva." },
  { slug: "mision-night", reason: "Alojamiento, no experiencia operativa de reserva." }
];

export const DEFAULT_OPS_NOTICES = [
  {
    slug: "night-walking-tour",
    message: "Atención: Esta actividad requiere levantar velas LED para su realización. Coordinar con Romina"
  }
];
