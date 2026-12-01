// The demo script is a product feature: it must keep passing (it exercises both definition-of-done workflows end to end).
const test = require("node:test");
process.env.AETHER_PREAUTH ??= "test,build"; // fixture repositories written by these tests; the OS jail may be unavailable on CI
const assert = require("node:assert/strict");
const path = require("path");
const { spawnSync } = require("child_process");
test("scripts/demo.js: autonomous run and OATH ship both pass against a temp repo and a local bare remote", () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "demo.js"), "--quiet"], { encoding: "utf-8", timeout: 240000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const res = JSON.parse(r.stdout);
  assert.equal(res.ok, true, JSON.stringify(res.steps.filter((s) => !s.ok)));
  assert.equal(res.steps.length, 10);
  assert.ok(res.remoteBranch.some((b) => b.includes("feature/autopilot")));
});
