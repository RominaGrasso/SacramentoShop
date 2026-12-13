import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { backendEnvPath } from "./load-env.js";

test("backendEnvPath is backend/.env regardless of cwd", () => {
  const resolved = backendEnvPath();
  assert.equal(path.basename(resolved), ".env");
  assert.equal(path.basename(path.dirname(resolved)), "backend");
});
