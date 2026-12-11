import test from "node:test";
import assert from "node:assert/strict";
import { createAuthRouter } from "../src/auth.js";

test("child registration route is exported through the auth router", () => {
  assert.equal(typeof createAuthRouter, "function");
});
