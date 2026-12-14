import assert from "node:assert/strict";
import test from "node:test";
import {
  adminLoginUrl,
  composeInviteEmail,
  composePasswordResetEmail,
  escapeHtml,
  inviteIsMocked,
  publicSiteOrigin,
  resetPasswordUrl,
  sendInviteEmail,
  sendPasswordResetEmail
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
  const portal = adminLoginUrl();
  assert.equal(portal, `${publicSiteOrigin()}/Home/admin.html`);
  assert.match(mail.text, /Una vez activada tu cuenta/);
  assert.match(mail.text, new RegExp(portal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(mail.text, /guardar este enlace en tus favoritos/);
  assert.equal(mail.html.includes(`href="${escapeHtml(portal)}"`), true);
});

test("invite portal login URL follows OPS_PUBLIC_ORIGIN instead of production", () => {
  const previous = process.env.OPS_PUBLIC_ORIGIN;
  process.env.OPS_PUBLIC_ORIGIN = "http://127.0.0.1:4173";
  try {
    const portal = adminLoginUrl();
    assert.equal(portal, "http://127.0.0.1:4173/Home/admin.html");
    const mail = composeInviteEmail({ role: "guide", firstName: "Nela", resetUrl: resetPasswordUrl("local-token") });
    assert.match(mail.text, /http:\/\/127\.0\.0\.1:4173\/Home\/admin\.html/);
    assert.match(mail.html, /http:\/\/127\.0\.0\.1:4173\/Home\/admin\.html/);
    assert.doesNotMatch(mail.text.split("Te recomendamos")[0], /https:\/\/sacraadventures\.com\/Home\/admin\.html/);
  } finally {
    if (previous == null) delete process.env.OPS_PUBLIC_ORIGIN;
    else process.env.OPS_PUBLIC_ORIGIN = previous;
  }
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

test("password reset email uses institutional HTML for guides and staff", () => {
  const guide = composePasswordResetEmail({
    role: "guide",
    firstName: 'Adrián <img src=x onerror=alert(1)>',
    resetUrl
  });
  assert.equal(guide.subject, "Restablecé tu contraseña del Portal de Guías");
  assert.match(guide.text, /Portal de Guías/);
  assert.match(guide.text, /caduca en 2 horas/);
  assert.match(guide.text, /Restablecer|definir una nueva contraseña/i);
  assert.equal(guide.html.includes(`href="${escapeHtml(resetUrl)}"`), true);
  assert.match(guide.html, /Restablecer contraseña/);
  assert.match(guide.html, /sacramento-logo-new\.svg/);
  assert.match(guide.html, /#2f67a3/);
  assert.doesNotMatch(guide.html, /<img src=x onerror/);
  assert.match(guide.html, /Adrián &lt;img src=x onerror=alert\(1\)&gt;/);
  const portal = adminLoginUrl();
  assert.match(guide.text, new RegExp(portal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(guide.html.includes(`href="${escapeHtml(portal)}"`), true);

  const staff = composePasswordResetEmail({ role: "admin", firstName: "Romina", resetUrl });
  assert.equal(staff.subject, "Restablecé tu contraseña del admin");
  assert.match(staff.text, /panel de operaciones/);
  assert.match(staff.html, /Restablecer contraseña/);
  assert.match(staff.html, /panel de operaciones/);
});

test("password reset login URL follows OPS_PUBLIC_ORIGIN instead of production", () => {
  const previous = process.env.OPS_PUBLIC_ORIGIN;
  process.env.OPS_PUBLIC_ORIGIN = "http://127.0.0.1:4173";
  try {
    const mail = composePasswordResetEmail({
      role: "guide",
      firstName: "Nela",
      resetUrl: resetPasswordUrl("local-token")
    });
    assert.match(mail.text, /http:\/\/127\.0\.0\.1:4173\/Home\/admin\.html/);
    assert.match(mail.html, /http:\/\/127\.0\.0\.1:4173\/Home\/admin\.html/);
    assert.doesNotMatch(mail.html, /https:\/\/sacraadventures\.com\/Home\/admin\.html/);
  } finally {
    if (previous == null) delete process.env.OPS_PUBLIC_ORIGIN;
    else process.env.OPS_PUBLIC_ORIGIN = previous;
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
    const reset = await sendPasswordResetEmail({
      to: "nela.fake@example.test",
      role: "guide",
      firstName: "Nela",
      resetUrl: resetPasswordUrl("preview-token")
    });
    assert.equal(reset.sent, false);
    assert.equal(reset.reason, "mocked");
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = previous;
  }
});
