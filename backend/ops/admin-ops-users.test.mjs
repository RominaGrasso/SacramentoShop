import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../Home/admin-ops-users.js"),
  "utf8"
);

function load() {
  const context = { window: {}, document: undefined, globalThis: null };
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.window.SacramentoOpsUsers;
}

test("invite form payload includes guideId and omits names when a profile is selected", () => {
  const { buildInvitePayload } = load();
  const payload = JSON.parse(JSON.stringify(buildInvitePayload({
    email: "adrian.verde@example.test",
    role: "guide",
    firstName: "Otro",
    lastName: "Nombre",
    guideId: "11111111-1111-4111-8111-111111111111"
  })));
  assert.deepEqual(payload, {
    email: "adrian.verde@example.test",
    role: "guide",
    guideId: "11111111-1111-4111-8111-111111111111"
  });
});

test("selected guide id is read from the chosen option even if select.value is empty", () => {
  const { readSelectedGuideId } = load();
  const placeholder = { value: "", dataset: {}, getAttribute: () => "" };
  const adrian = {
    value: "",
    dataset: { guideId: "11111111-1111-4111-8111-111111111111" },
    getAttribute: (name) => (name === "data-guide-id" ? "11111111-1111-4111-8111-111111111111" : "")
  };
  assert.equal(
    readSelectedGuideId({ selectedIndex: 1, options: [placeholder, adrian] }),
    "11111111-1111-4111-8111-111111111111"
  );
  assert.equal(readSelectedGuideId({ selectedIndex: 0, options: [placeholder, adrian] }), null);
});

test("invite form payload keeps names and null guideId for staff", () => {
  const { buildInvitePayload } = load();
  const payload = JSON.parse(JSON.stringify(buildInvitePayload({
    email: "ops@example.test",
    role: "operations",
    firstName: "Romina",
    lastName: "G",
    guideId: ""
  })));
  assert.deepEqual(payload, {
    email: "ops@example.test",
    role: "operations",
    guideId: null,
    firstName: "Romina",
    lastName: "G"
  });
});
