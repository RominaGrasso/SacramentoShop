import assert from "node:assert/strict";
import test from "node:test";
import {
  composeInviteEmail,
  escapeHtml,
  inviteIsMocked,
  resetPasswordUrl,
  sendInviteEmail
} from "./invite-email.js";

const resetUrl = "https://sacraadventures.com/Home/admin-set-password.html?token=fake-token-12";

test("guide invite uses the portal copy, HTML button and escaped name", () => {
  const mail = composeInviteEmail({
    role: "guide",
    firstName: 'Adrián <img src=x onerror=alert(1)>',
    resetUrl
  });
  assert.equal(mail.subject, "¡Bienvenido al Portal de Guías de Sacramento Adventures!");
  assert.match(mail.text, /^Hola, Adrián <img src=x onerror=alert\(1\)>:/m);
  assert.match(mail.text, /Activar mi cuenta: https:\/\/sacraadventures\.com\/Home\/admin-set-password\.html\?token=fake-token-12/);
  assert.match(mail.text, /validez de 48 horas/);
  assert.match(mail.html, /Activar mi cuenta/);
  assert.equal(mail.html.includes(`href="${escapeHtml(resetUrl)}"`), true);
  assert.match(mail.html, /sacramento-logo-new\.svg/);
  assert.match(mail.html, /#2f67a3/);
  assert.match(mail.html, /#66a6e6/);
  assert.doesNotMatch(mail.html, /<img src=x onerror/);
  assert.match(mail.html, /Adrián &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(mail.html, /Consultar tu agenda de actividades asignadas/);
});

test("non-guide invites keep the original staff copy without HTML", () => {
  for (const role of ["admin", "operations", "finance", undefined]) {
    const mail = composeInviteEmail({ role, firstName: "Romina", resetUrl });
    assert.equal(mail.subject, "Acceso al admin de Sacramento Adventures");
    assert.equal(
      mail.text,
      `Te invitaron al panel de operaciones. Definí tu contraseña (el enlace caduca): ${resetUrl}\n\nSi no esperabas este mensaje, ignorálo.`
    );
    assert.equal(mail.html, undefined);
  }
});

test("invite sending stays mocked outside production and never calls Resend", async () => {
  const previous = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error("no debe enviarse correo en pruebas");
  };
  try {
    assert.equal(inviteIsMocked(), true);
    const result = await sendInviteEmail({
      to: "adrian.fake@example.test",
      role: "guide",
      firstName: "Adrián",
      resetUrl: resetPasswordUrl("preview-token")
    });
    assert.equal(result.sent, false);
    assert.equal(result.reason, "mocked");
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = previous;
  }
});
