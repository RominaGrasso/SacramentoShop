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

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function greetingName(firstName) {
  return String(firstName || "").trim();
}

const STAFF_SUBJECT = "Acceso al admin de Sacramento Adventures";

function staffInviteText(resetUrl) {
  return `Te invitaron al panel de operaciones. Definí tu contraseña (el enlace caduca): ${resetUrl}\n\nSi no esperabas este mensaje, ignorálo.`;
}

export function composeInviteEmail({ role, firstName, resetUrl } = {}) {
  const url = String(resetUrl || "");
  if (role !== "guide") {
    return { subject: STAFF_SUBJECT, text: staffInviteText(url) };
  }
  const name = greetingName(firstName);
  const hello = name ? `Hola, ${name}:` : "Hola:";
  const text = [
    hello,
    "",
    "¡Te damos la bienvenida a nuestro nuevo Portal de Guías!",
    "",
    "Creamos este espacio para facilitar la organización de nuestras actividades y mejorar la comunicación de nuestro equipo.",
    "",
    "Desde el portal podrás:",
    "",
    "- Consultar tu agenda de actividades asignadas.",
    "- Visualizar horarios, pasajeros y puntos de encuentro.",
    "- Recibir notificaciones sobre nuevas asignaciones y modificaciones.",
    "- Consultar tu disponibilidad.",
    "- Registrar el resultado de las actividades realizadas.",
    "",
    "Para activar tu cuenta, configurá tu contraseña personal.",
    "",
    `Activar mi cuenta: ${url}`,
    "",
    "Este enlace es personal, de un solo uso y tiene una validez de 48 horas.",
    "",
    "¡Gracias por ser parte de Sacramento Adventures y por acompañarnos en esta nueva etapa!",
    "",
    "Equipo de Sacramento Adventures",
    "https://sacraadventures.com"
  ].join("\n");
  return {
    subject: "¡Bienvenido al Portal de Guías de Sacramento Adventures!",
    text,
    html: guideInviteHtml({ name, url })
  };
}

function guideInviteHtml({ name, url }) {
  const origin = publicSiteOrigin();
  const logoSrc = `${origin}/Assets/images/sacramento-logo-new.svg`;
  const safeName = escapeHtml(name);
  const safeUrl = escapeHtml(url);
  const hello = name ? `Hola, ${safeName}:` : "Hola:";
  const items = [
    "Consultar tu agenda de actividades asignadas.",
    "Visualizar horarios, pasajeros y puntos de encuentro.",
    "Recibir notificaciones sobre nuevas asignaciones y modificaciones.",
    "Consultar tu disponibilidad.",
    "Registrar el resultado de las actividades realizadas."
  ];
  const bullets = items.map((item) => `
                <tr>
                  <td style="padding:0 0 8px 0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:24px;color:#333333;">
                    <span style="color:#2f67a3;font-weight:bold;">•</span>&nbsp;${escapeHtml(item)}
                  </td>
                </tr>`).join("");
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Portal de Guías de Sacramento Adventures</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f7fb;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">
    Activá tu cuenta del Portal de Guías de Sacramento Adventures.
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f7fb;">
    <tr>
      <td align="center" style="padding:24px 12px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;">
          <tr>
            <td align="center" style="padding:28px 32px 16px 32px;border-bottom:4px solid #66a6e6;">
              <img src="${escapeHtml(logoSrc)}" width="220" alt="Sacramento Adventures" style="display:block;width:220px;max-width:80%;height:auto;border:0;"/>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px 8px 32px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:24px;color:#333333;">
              <p style="margin:0 0 16px 0;">${hello}</p>
              <p style="margin:0 0 16px 0;font-size:20px;line-height:28px;color:#2f67a3;font-weight:bold;">¡Te damos la bienvenida a nuestro nuevo Portal de Guías!</p>
              <p style="margin:0 0 20px 0;">Creamos este espacio para facilitar la organización de nuestras actividades y mejorar la comunicación de nuestro equipo.</p>
              <p style="margin:0 0 12px 0;font-weight:bold;color:#2f67a3;">Desde el portal podrás:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${bullets}
              </table>
              <p style="margin:20px 0;">Para activar tu cuenta, configurá tu contraseña personal.</p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:8px 32px 24px 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" bgcolor="#2f67a3" style="background-color:#2f67a3;border-radius:6px;">
                    <a href="${safeUrl}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:20px;color:#ffffff;text-decoration:none;font-weight:bold;">Activar mi cuenta</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px 28px 32px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#555555;">
              <p style="margin:0 0 16px 0;">Este enlace es personal, de un solo uso y tiene una validez de 48 horas.</p>
              <p style="margin:0 0 16px 0;">¡Gracias por ser parte de Sacramento Adventures y por acompañarnos en esta nueva etapa!</p>
              <p style="margin:0;">Equipo de Sacramento Adventures<br/>
              <a href="https://sacraadventures.com" style="color:#2f67a3;text-decoration:none;">https://sacraadventures.com</a></p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendInviteEmail({ to, resetUrl, role, firstName } = {}) {
  if (inviteIsMocked()) return { sent: false, reason: "mocked" };
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) return { sent: false, reason: "unconfigured" };
  const from = String(process.env.RESEND_FROM || process.env.OPS_INVITE_FROM || "").trim();
  if (!from) return { sent: false, reason: "unconfigured" };
  const message = composeInviteEmail({ role, firstName, resetUrl });
  const payload = {
    from,
    to: [to],
    subject: message.subject,
    text: message.text
  };
  if (message.html) payload.html = message.html;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) return { sent: false, reason: "send_failed" };
  return { sent: true };
}
