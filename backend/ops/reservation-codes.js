export async function nextPublicCode(client) {
  const year = new Date().getUTCFullYear().toString().slice(-2);
  const seq = await client.query("SELECT nextval('ops.reservation_public_code_seq')::int AS n");
  const n = String(seq.rows[0].n).padStart(5, "0");
  return `SA-${year}-${n}`;
}
