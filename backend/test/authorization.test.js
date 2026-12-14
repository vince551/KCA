import test from "node:test";
import assert from "node:assert/strict";
import { getPermissions, hasPermission, requirePermission } from "../src/authorization.js";

test("public child access is limited to public participation capabilities", () => {
  assert.deepEqual(getPermissions("public_child"), [
    "notifications:read_own", "consultations:respond", "workspace:read", "forums:read", "proposals:read", "proposals:create",
    "profile:read_own", "documents:read"
  ]);
  assert.equal(hasPermission("public_child", "votes:cast"), false);
  assert.equal(hasPermission("public_child", "assembly:read"), false);
  assert.equal(hasPermission("public_child", "proposals:create"), true);
  assert.equal(hasPermission("public_child", "notifications:read_own"), true);
});

test("Assembly and operational roles receive only their assigned capabilities", () => {
  assert.equal(hasPermission("delegate", "votes:cast"), true);
  assert.equal(hasPermission("delegate", "sittings:preside"), false);
  assert.equal(hasPermission("speaker", "sittings:preside"), true);
  assert.equal(hasPermission("speaker", "motions:preside"), true);
  assert.equal(hasPermission("delegate", "motions:preside"), false);
  assert.equal(hasPermission("clerk", "records:manage"), true);
  assert.equal(hasPermission("coordinator", "children:review"), true);
  assert.equal(hasPermission("coordinator", "votes:cast"), false);
  assert.equal(hasPermission("stakeholder", "stakeholder:updates:create"), true);
  assert.equal(hasPermission("stakeholder", "profile:read_own"), true);
  assert.equal(hasPermission("stakeholder", "documents:read"), true);
  assert.equal(hasPermission("admin", "roles:manage"), true);
  assert.equal(hasPermission("admin", "children:review"), false);
});

test("unknown roles receive no permissions and permission middleware denies by default", () => {
  assert.deepEqual(getPermissions("unknown"), []);
  let nextCalled = false;
  const guard = requirePermission("votes:cast");
  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  guard({ auth: { role: "public_child" } }, response, () => { nextCalled = true; });
  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.body, { error: "permission_denied" });
  assert.equal(nextCalled, false);
});
