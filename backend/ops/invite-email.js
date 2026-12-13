export function publicSiteOrigin() {
  const raw = String(process.env.OPS_PUBLIC_ORIGIN || "").trim();
  if (raw) return raw.replace(/\/+$/, "");
  return "https://sacraadventures.com";
}

export function resetPasswordUrl(plainToken) {
  const origin = publicSiteOrigin();
  return `${origin}/Home/admin-set-password.html?token=${encodeURIComponent(plainToken)}`;
}

export function inviteIsMocked() {
  if (process.env.NODE_ENV === "production") return false;
  if (/^(1|true|yes)$/i.test(String(process.env.OPS_INVITE_MOCK || "1"))) return true;
  return !String(process.env.RESEND_API_KEY || "").trim();
}

export function mayReturnResetUrl() {
  return process.env.NODE_ENV !== "production" && /^(1|true)$/i.test(String(process.env.OPS_RETURN_RESET_URL || ""));
}

export async function sendInviteEmail({ to, resetUrl }) {
  if (inviteIsMocked()) return { sent: false, reason: "mocked" };
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) return { sent: false, reason: "unconfigured" };
  const from = String(process.env.RESEND_FROM || process.env.OPS_INVITE_FROM || "").trim();
  if (!from) return { sent: false, reason: "unconfigured" };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: "Acceso al admin de Sacramento Adventures",
      text: `Te invitaron al panel de operaciones. Definí tu contraseña (el enlace caduca): ${resetUrl}\n\nSi no esperabas este mensaje, ignorálo.`
    })
  });
  if (!res.ok) return { sent: false, reason: "send_failed" };
  return { sent: true };
}
