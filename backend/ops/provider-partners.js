// Source: Home/index.html, first pass of section.partners. The second pass
// repeats the same images for the carousel animation.
export const PARTNER_PROVIDERS = [
  ["Las Liebres", "logoliebres.jpg"],
  ["Anita", "anitalogo.jpg"],
  ["Refugio", "logorefugio.jpg"],
  ["Bruma", "brumalogo.webp"],
  ["Sio Sushi", "siologo.jpg"],
  ["Charco Bistró", "logocharcosinfondo.jpg"],
  ["Posada La Misión", "misionlogo.jpg", ["La Misión", "La Mision"]],
  ["Sheraton Colonia Golf & Spa Resort", "sheratonlogo.jpg"],
  ["Radisson Hotels & Resorts", "radissonlogo.jpg"],
  ["Casa Viera", "casavieralogo.jpg"],
  ["Barbot", "barbotlogo.jpg"],
  ["El Legado", "legadologo.jpg"],
  ["Viñedos y Olivares del Quintón", "quintonlogo.jpg"],
  ["Hacienda del Sacramento", "haciendalogo.jpg"],
  ["Familia Fripp", "logofripp.png"],
  ["Vinos del Mundo", "vinosdellogo.jpg"],
  ["Vinoteca de la Colonia", "vinotecalogo.jpeg"],
  ["S34 Gin", "s34ginlogo.png"],
  ["Tour Náutico Colonia", "malibulogo.jpg", ["Tour Nautico Colonia"]],
  ["Casa Petit", "casapetitlogo.webp"],
  ["Viaggio", "logo-viaggio.jpg"],
  ["e-TAXI Colonia", "logoetaxi.jpg"],
  ["Buquebus", "buquebuslogo.jpeg"]
].map(([name, file, aliases = []]) => ({ name, logoPath: `/Assets/images/${file}`, aliases }));

export async function initializePartnerProviders(client) {
  // Serialize retries; existing records (including inactive ones) are unchanged.
  await client.query("LOCK TABLE ops.providers IN SHARE ROW EXCLUSIVE MODE");
  let inserted = 0;
  for (const { name, logoPath, aliases } of PARTNER_PROVIDERS) {
    const key = logoPath.split("/").pop();
    const existing = await client.query(
      `SELECT id, partner_key FROM ops.providers
       WHERE partner_key = $1 OR (partner_key IS NULL AND (logo_path = $2 OR lower(btrim(name)) = ANY($3::text[])))
       ORDER BY (partner_key IS NOT NULL) DESC, created_at, id
       LIMIT 1`,
      [key, logoPath, [name, ...aliases].map((value) => value.toLowerCase())]
    );
    if (existing.rows[0]) {
      if (!existing.rows[0].partner_key) {
        await client.query(`UPDATE ops.providers SET partner_key = $1 WHERE id = $2`, [key, existing.rows[0].id]);
      }
      continue;
    }
    const result = await client.query(
      `INSERT INTO ops.providers (name, logo_path, collaboration, partner_key)
       VALUES ($1, $2, 'commercial', $3)`,
      [name, logoPath, key]
    );
    inserted += result.rowCount;
  }
  return inserted;
}
