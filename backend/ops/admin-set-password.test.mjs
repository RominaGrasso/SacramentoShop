import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../Home/admin-set-password.js"),
  "utf8"
);

function load() {
  const context = { window: {}, location: {}, globalThis: null };
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.window.SacramentoOpsSetPassword;
}

test("activation confirmation copy differs for guides and staff", () => {
  const { activationCopy } = load();
  const guide = activationCopy("guide");
  assert.equal(guide.title, "¡Tu cuenta está lista!");
  assert.match(guide.body, /Portal de Guías/);
  assert.equal(guide.button, "Ingresar al Portal de Guías");
  const staff = activationCopy("admin");
  assert.equal(staff.title, "¡Tu cuenta está lista!");
  assert.match(staff.body, /panel de operaciones/);
  assert.equal(staff.button, "Ingresar al Admin");
  assert.equal(activationCopy("operations").button, "Ingresar al Admin");
  assert.equal(activationCopy("finance").button, "Ingresar al Admin");
});

test("activation entry URL stays on the current origin in local tests", () => {
  const { adminEntryUrl } = load();
  assert.equal(
    adminEntryUrl({ hostname: "127.0.0.1", href: "http://127.0.0.1:4173/Home/admin-set-password.html?token=x", origin: "http://127.0.0.1:4173", protocol: "http:" }),
    "http://127.0.0.1:4173/Home/admin.html"
  );
  assert.equal(
    adminEntryUrl({ hostname: "localhost", href: "http://localhost:4173/Home/admin-set-password.html", origin: "http://localhost:4173", protocol: "http:" }),
    "http://localhost:4173/Home/admin.html"
  );
  assert.equal(
    adminEntryUrl({ hostname: "sacraadventures.com", href: "https://sacraadventures.com/Home/admin-set-password.html", origin: "https://sacraadventures.com", protocol: "https:" }),
    "https://sacraadventures.com/Home/admin.html"
  );
  assert.equal(
    adminEntryUrl({ hostname: "example.com", origin: "", protocol: "https:" }),
    "https://sacraadventures.com/Home/admin.html"
  );
});
