#!/usr/bin/env node
// AETHER demo: runs BOTH definition-of-done workflows against a throw-away repository and a LOCAL bare remote.
// Nothing here touches your repositories or any real remote.   node scripts/demo.js [--live] [--keep] [--quiet]
//   default : fully offline (the fix is supplied as a patch, so no model is needed)
//   --live  : let your configured model (NEBIUS_API_KEY / AETHER_BASE_URL) write the fix itself
const fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");
const CLI = path.join(__dirname, "..", "dist", "index.js");
const args = new Set(process.argv.slice(2));
const quiet = args.has("--quiet"), live = args.has("--live");
const say = (s = "") => { if (!quiet) console.log(s); };
const h = (s) => say(`\n\x1b[38;5;208m━━ ${s} \x1b[0m`);
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
const W = (dir, f, c) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
function aether(cwd, a, env = {}) { const r = spawnSync(process.execPath, [CLI, ...a], { cwd, encoding: "utf-8", input: "", env: { ...process.env, ...(live ? {} : { NEBIUS_API_KEY: "" }), AETHER_HOME: path.join(base, "home"), // The OS jail is Linux-only; on other platforms running the throw-away repo's own tests must be pre-authorized or the run stops at approval.
  AETHER_PREAUTH: process.env.AETHER_PREAUTH ?? "test,build", ...env } }); if (!quiet) process.stdout.write(r.stdout + r.stderr); return r; }

if (!fs.existsSync(CLI)) { console.error("Build first: npm run build"); process.exit(2); }
const base = fs.mkdtempSync(path.join(os.tmpdir(), "aether-demo-"));
const bare = path.join(base, "origin.git"), dir = path.join(base, "shop");
git(base, "init", "-q", "--bare", "-b", "main", bare); fs.mkdirSync(dir); git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "demo@aether.dev"); git(dir, "config", "user.name", "AETHER demo");
W(dir, "package.json", JSON.stringify({ name: "demo-shop", version: "1.0.0", scripts: { test: "node --test" } }, null, 2));
W(dir, "src/cart.js", "function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\nmodule.exports = { total };\n");
W(dir, "test/cart.test.js", "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { total } = require('../src/cart');\ntest('total multiplies price by quantity', () => { assert.equal(total([{ price: 2, qty: 3 }, { price: 1, qty: 1 }]), 7); });\ntest('total of an empty cart is zero', () => { assert.equal(total([]), 0); });\n");
git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: initial demo shop"); git(dir, "remote", "add", "origin", bare); git(dir, "push", "-q", "-u", "origin", "main");
const result = { workspace: dir, steps: [] }; const mark = (name, ok, detail = "") => { result.steps.push({ name, ok, detail }); say(`  ${ok ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✖\x1b[0m"} ${name}${detail ? " — " + detail : ""}`); };

h("1 · Codebase intelligence (deterministic, offline)");
aether(dir, ["context", "cart total quantity"]);

h("2 · Autonomous run: problem → plan → isolated worktree → failing baseline → fix → tests → verify → report");
const request = "The cart total is wrong: total() ignores the quantity of each item";
const fix = path.join(base, "fix.json");
W(base, "fix.json", JSON.stringify({ edits: [{ path: "src/cart.js", action: "replace", find: "sum + item.price", replace: "sum + item.price * item.qty" }] }));
const before = git(dir, "status", "--porcelain").stdout;
const run = aether(dir, ["run", request, "--json", ...(live ? [] : ["--patch", fix])]);
let rep = {}; try { rep = JSON.parse(run.stdout); } catch { /* shown above */ }
mark("run verified", rep.status === "verified", `${rep.attempts?.length ?? 0} attempt(s), baseline ${rep.baseline?.ok ? "green" : "RED"} → final ${rep.final?.ok ? "green" : "red"}`);
mark("original working tree untouched while waiting for approval", git(dir, "status", "--porcelain").stdout === before && rep.apply?.state === "pending", `apply: ${rep.apply?.state}`);
const iso = rep.isolation || {}, jail = iso.jail || {};
// Honest = the report's claim matches reality: an active jail must say so AND every protection it claims; no jail must not claim a boundary.
const honest = jail.active ? iso.level === "workspace+os-jail" && iso.osBoundary === true && jail.networkIsolated && jail.pidIsolated && jail.fsWriteProtected && jail.capsDropped : iso.level === "workspace" && iso.osBoundary === false;
mark("isolation reported honestly", !!honest, jail.active ? "workspace + OS jail (no network, no host PIDs, read-only FS outside the workspace; not a container/VM)" : "workspace (git worktree) — NOT an OS sandbox" + (jail.reason ? ` (${jail.reason})` : ""));
say(`\n  Approving the apply explicitly:  aether apply ${rep.runId} --yes`);
const ap = aether(dir, ["apply", rep.runId, "--yes"]);
mark("patch applied only after approval", ap.status === 0 && /price \* item\.qty/.test(fs.readFileSync(path.join(dir, "src/cart.js"), "utf-8")));
mark("the project's own tests now pass", spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf-8" }).status === 0); // spawnSync("npm") cannot launch the .cmd shim on Windows
const report = aether(dir, ["report", rep.runId]);
mark("engineering report generated from recorded facts", /## Verification/.test(report.stdout) && /OS jail: (active|not active)/.test(report.stdout));

h("3 · OATH: stage → review → commit → push to a specified remote branch (controlled, nothing silent)");
aether(dir, ["oath", "status"]);
const dry = aether(dir, ["oath", "ship", "--all", "--branch", "feature/autopilot", "--remote", "origin", "-m", "fix(cart): multiply price by quantity", "--dry-run"]);
mark("dry run plans every step, executes none", dry.status === 0 && git(bare, "rev-parse", "--verify", "-q", "refs/heads/feature/autopilot").stdout === "");
const pend = aether(dir, ["oath", "ship", "--all", "--branch", "feature/autopilot", "--remote", "origin", "-m", "fix(cart): multiply price by quantity"]);
mark("without --yes (not a terminal) it stops for approval; nothing pushed", pend.status === 2 && git(bare, "rev-parse", "--verify", "-q", "refs/heads/feature/autopilot").stdout === "");
git(dir, "switch", "-q", "main"); git(dir, "branch", "-D", "feature/autopilot");
const go = aether(dir, ["oath", "ship", "--all", "--branch", "feature/autopilot", "--remote", "origin", "-m", "fix(cart): multiply price by quantity", "--yes"]);
const head = git(dir, "rev-parse", "HEAD").stdout.trim();
mark("shipped: staged → committed → pushed with upstream", go.status === 0 && git(bare, "rev-parse", "refs/heads/feature/autopilot").stdout.trim() === head);
const force = spawnSync(process.execPath, [CLI, "oath", "push", "--force"], { cwd: dir, encoding: "utf-8", input: "" });
mark("force-push is not even an option", force.status !== 0 && /unknown option/i.test(force.stderr + force.stdout));

result.ok = result.steps.every((s) => s.ok); result.remoteBranch = git(bare, "branch", "--list").stdout.trim().split("\n").map((s) => s.trim());
if (quiet) console.log(JSON.stringify(result)); else { h(result.ok ? "ALL CHECKS PASSED" : "SOMETHING FAILED"); say(`  Remote branches: ${result.remoteBranch.join(", ")}`); say(`  Audit trail:     ${path.join(dir, ".aether", "audit")}`); }
if (!args.has("--keep")) fs.rmSync(base, { recursive: true, force: true }); else say(`  Kept: ${base}`);
process.exit(result.ok ? 0 : 1);
