/**
 * Frozen commercial checkout expectations from commit 1d19e2a
 * (Home/home-card-prices.js + per-page package/pricePerPerson in Actividades/*.html).
 * Do not derive these by calling the live total calculator under test.
 */
module.exports = {
  "asado-boat": { experience: "asado_boat", amount: 60, people: 1, currency: "USD" },
  barbot: { experience: "barbot", amount: 35, people: 1, currency: "USD" },
  "barbot-brewpub": { experience: "barbot_brewpub", amount: 45, people: 1, currency: "USD" },
  "bodega-boutique": { experience: "bodega_boutique", amount: 90, people: 1, currency: "USD" },
  bruma: { experience: "bruma", amount: 50, people: 1, currency: "USD" },
  candombe: { experience: "candombe", amount: 50, people: 1, currency: "USD" },
  chivito: { experience: "chivito", amount: 40, people: 1, currency: "USD" },
  "colonia-wellness": { experience: "colonia-wellness", amount: 95, people: 1, currency: "USD" },
  "experiencia-bodega": { experience: "exp_bodega", amount: 45, people: 1, currency: "USD" },
  food1: { experience: "refugio", amount: 70, people: 1, currency: "USD" },
  "fullday-colonia": { experience: "fullday_colonia", amount: 130, people: 1, currency: "USD" },
  "golden-mile": { experience: "golden-mile", amount: 240, people: null, currency: "USD" },
  golfcart: { experience: "golfcart", amount: 160, people: 1, currency: "USD" },
  "historic-lasliebres": { experience: "historic_lasliebres", amount: 125, people: 1, currency: "USD" },
  lasliebres: { experience: "lasliebres", amount: 190, people: 1, currency: "USD" },
  "lasliebres-dining": { experience: "lasliebres_dining", amount: 160, people: 1, currency: "USD" },
  legado: { experience: "legado", amount: 45, people: 1, currency: "USD" },
  "montevideo-ciudad-vieja": { experience: "mvd_walking", amount: 200, people: 4, currency: "USD" },
  "night-walkingtour": { experience: "night-walkingtour", amount: 20, people: 1, currency: "USD" },
  plaza1: { experience: "plaza_anita", amount: 80, people: 1, currency: "USD" },
  "private-walkingtour": { experience: "private-walkingtour", amount: 40, people: 1, currency: "USD" },
  quinton: { experience: "quinton", amount: 240, people: 2, currency: "USD" },
  "s34-gin": { experience: "s34_gin", amount: 100, people: 2, currency: "USD" },
  sio: { experience: "sio_special_night", amount: 70, people: 1, currency: "USD" },
  "sunset-boat": { experience: "sunset_boat", amount: 40, people: 1, currency: "USD" },
  "traslado-plaza-letras": { experience: "traslado_plaza_letras", amount: 50, people: 1, currency: "USD" },
  vinos: { experience: "vinos", amount: 30, people: 1, currency: "USD" },
  "walking-asado": { experience: "walking_asado", amount: 72, people: 1, currency: "USD" },
  "walking-charco": {
    experience: "walking_charco",
    amount: 130,
    people: 1,
    currency: "USD",
    checkout: "whatsapp"
  }
};
