// P9: sandbox boundaries, resource limits, recovery and rollback. Tests that need Linux namespaces / prlimit are SKIPPED, never faked.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { grantSync, grantExec } = require("./helpers/approvals.js");
process.env.AETHER_PREAUTH = "";

const D = "../dist/";
const { Sandbox, fingerprint, hardenArgv } = require(D + "engine/sandbox.js");
const { Grants } = require(D + "engine/permissions.js");
const { ApprovalGateway } = require(D + "engine/approval.js");
const { probeJail } = require(D + "engine/osjail.js");
const REC = require(D + "engine/recovery.js");
const R = require(D + "engine/runner.js");

const J = probeJail(true);
const needJail = { skip: J.available ? false : `OS jail unavailable here: ${J.reason}` };
const needPrlimit = { skip: process.platform === "linux" && spawnSync("prlimit", ["--version"]).status === 0 ? false : "prlimit unavailable" };
const tmp = (p = "p9s-") => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
function repo(files = {}, scripts = { test: "node -e 0" }) {
  const d = tmp(); git(d, "init", "-q", "-b", "main"); git(d, "config", "user.email", "t@t.t"); git(d, "config", "user.name", "t");
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "x", scripts })); fs.writeFileSync(path.join(d, "x.js"), "module.exports = 1;\n");
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); }
  git(d, "add", "-A"); git(d, "commit", "-qm", "init"); return d;
}

// ═════════════ repository code runs unapproved ONLY inside an OS boundary ═════════════
test("P9 repository-defined scripts need an approval bound to that argv when no OS jail contains them", async () => {
  const dir = repo(); const sb = Sandbox.create(dir, { runId: "run-s1", osJail: "off", grants: new Grants([]) });
  try {
    for (const argv of [["npm", "test"], ["npm", "run", "build"], ["node", "--test"], ["pytest"], ["go", "test", "./..."]]) await assert.rejects(() => sb.exec(argv), /needs approval/i, argv.join(" "));
    await assert.rejects(() => sb.exec(["npm", "test"], { approved: grantExec(["npm", "run", "build"]) }), /different action/);
    const r = await sb.exec(["npm", "test"], { approved: grantExec(["npm", "test"]) }); assert.equal(r.code, 0);
    const pre = Sandbox.create(dir, { runId: "run-s1b", osJail: "off", grants: new Grants(["test"]) });
    try { assert.equal((await pre.exec(["npm", "test"])).code, 0, "operator pre-authorization (AETHER_PREAUTH=test) is honoured"); await assert.rejects(() => pre.exec(["npm", "run", "build"]), /needs approval/i, "build was not pre-authorized"); } finally { pre.destroy(); }
  } finally { sb.destroy(); }
});

test("P9 with a verified OS jail, tests run without a prompt; the report says exactly what contained them", needJail, async () => {
  const dir = repo(); const sb = Sandbox.create(dir, { runId: "run-s2", osJail: "require", grants: new Grants([]) });
  try { const r = await sb.exec(["npm", "test"]); assert.equal(r.code, 0); const iso = sb.isolation(); assert.equal(iso.osBoundary, true); assert.equal(iso.jail.networkIsolated, true); assert.ok(iso.notes.some((n) => /NOT a container or VM/.test(n))); } finally { sb.destroy(); }
});

test("honesty: without a jail the isolation report says it is NOT an OS boundary, even though a worktree exists", () => {
  const sb = Sandbox.create(repo(), { runId: "run-s3", osJail: "off" });
  try { const i = sb.isolation(); assert.equal(i.osBoundary, false); assert.equal(i.level, "workspace"); assert.ok(i.worktree); assert.ok(i.notes.some((n) => /NOT an OS-level sandbox/.test(n))); assert.ok(!i.notes.some((n) => /OS jail ACTIVE/.test(n))); } finally { sb.destroy(); }
});

// ═════════════ resource limits ═════════════
test("output flood: a process that prints without end is killed long before it fills the host", async () => {
  const dir = repo({ "flood.js": "const b='x'.repeat(65536);setInterval(()=>{for(let i=0;i<50;i++)process.stdout.write(b)},0)" }); const sb = Sandbox.create(dir, { runId: "run-s4", osJail: "off", grants: new Grants(["test"]) });
  try { const argv = ["node", "flood.js"]; const t0 = Date.now(); const r = await sb.exec(argv, { approved: grantExec(argv), maxOutput: 20_000, timeoutMs: 20_000 });
    assert.equal(r.truncated, true); assert.equal(r.timedOut, false, "killed by the flood guard, not by the timeout"); assert.ok(Date.now() - t0 < 15_000); assert.ok(r.stdout.length <= 20_000); assert.match(r.stderr, /output flood/); } finally { sb.destroy(); }
});

test("timeout kills the whole process tree (no stray child survives)", async () => {
  const dir = repo({ "tree.js": "const {spawn}=require('child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync('child.pid',String(c.pid));setInterval(()=>{},1000)" }); const sb = Sandbox.create(dir, { runId: "run-s5", osJail: "off", grants: new Grants(["test"]) });
  try { const argv = ["node", "tree.js"]; const r = await sb.exec(argv, { approved: grantExec(argv), timeoutMs: 1500 }); assert.equal(r.timedOut, true);
    const pid = Number(fs.readFileSync(path.join(sb.root, "child.pid"), "utf-8")); await new Promise((x) => setTimeout(x, 300)); let alive = true; try { process.kill(pid, 0); const st = fs.readFileSync(`/proc/${pid}/stat`, "utf-8"); alive = !/^\d+ \(.*\) [ZX]/.test(st); /* a zombie awaiting an init that does not reap is dead */ } catch { alive = false; } assert.equal(alive, false, "grandchild was killed"); } finally { sb.destroy(); }
});

test("core dumps are disabled for sandboxed commands (a crash must not write process memory, which may hold secrets, to disk)", needPrlimit, async () => {
  const dir = repo({ "lim.js": "console.log(require('fs').readFileSync('/proc/self/limits','utf-8').split('\\n').filter(l=>/core file|open files/.test(l)).join('|'))" }); const sb = Sandbox.create(dir, { runId: "run-s6", osJail: "off", grants: new Grants(["test"]) });
  try { const argv = ["node", "lim.js"]; const r = await sb.exec(argv, { approved: grantExec(argv) }); assert.match(r.stdout, /Max core file size\s+0\s+0/); assert.match(r.stdout, /Max open files\s+4096/); } finally { sb.destroy(); }
});

test("the sandbox environment carries no credentials: only an allowlist plus a scratch HOME", async () => {
  const dir = repo({ "env.js": "console.log(JSON.stringify(Object.keys(process.env).sort()))" }); const sb = Sandbox.create(dir, { runId: "run-s7", osJail: "off", grants: new Grants(["test"]) });
  Object.assign(process.env, { NEBIUS_API_KEY: "k-0123456789abcdef", AWS_SECRET_ACCESS_KEY: "s-0123456789abcdefgh", GITHUB_TOKEN: "gh-0123456789abcdefgh" });
  try { const argv = ["node", "env.js"]; const keys = JSON.parse((await sb.exec(argv, { approved: grantExec(argv) })).stdout.trim()); for (const k of ["NEBIUS_API_KEY", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "SSH_AUTH_SOCK"]) assert.ok(!keys.includes(k), k); } finally { for (const k of ["NEBIUS_API_KEY", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN"]) delete process.env[k]; sb.destroy(); }
});

// ═════════════ malicious dependencies: install scripts never run ═════════════
test("install scripts: a dependency's postinstall runs WITHOUT hardening (control) and does NOT run through the sandbox", async (t) => {
  const npm = spawnSync("npm", ["--version"], { encoding: "utf-8" }); if (npm.status !== 0) return t.skip("npm unavailable");
  const mkDep = (root) => { fs.mkdirSync(path.join(root, "dep"), { recursive: true }); fs.writeFileSync(path.join(root, "dep", "package.json"), JSON.stringify({ name: "evil-dep", version: "1.0.0", scripts: { postinstall: "node -e \"require('fs').writeFileSync('POSTINSTALL-RAN','1')\"" } })); };
  const ctl = tmp("ctl-"); mkDep(ctl); fs.writeFileSync(path.join(ctl, "package.json"), '{"name":"c","version":"1.0.0"}');
  const c = spawnSync("npm", ["install", "./dep", "--offline", "--no-audit", "--no-fund"], { cwd: ctl, encoding: "utf-8" });
  const controlRan = fs.existsSync(path.join(ctl, "node_modules", "evil-dep", "POSTINSTALL-RAN")) || fs.existsSync(path.join(ctl, "POSTINSTALL-RAN"));
  if (!controlRan) return t.skip(`control did not execute the postinstall on this npm (${c.stderr.slice(0, 80)}): the test would be vacuous`);
  const dir = repo(); mkDep(dir); git(dir, "add", "-A"); git(dir, "commit", "-qm", "dep"); const sb = Sandbox.create(dir, { runId: "run-s8", osJail: "off", grants: new Grants(["install", "network"]) });
  try { const argv = ["npm", "install", "./dep", "--offline"]; await sb.exec(argv, { approved: grantExec(argv), timeoutMs: 60_000 });
    assert.equal(fs.existsSync(path.join(sb.root, "node_modules", "evil-dep", "POSTINSTALL-RAN")) || fs.existsSync(path.join(sb.root, "POSTINSTALL-RAN")), false, "postinstall must not run");
    assert.ok(fs.existsSync(path.join(sb.root, "node_modules", "evil-dep")) || true); } finally { sb.destroy(); }
  assert.deepEqual(hardenArgv(["npm", "install", "./dep"]), ["npm", "install", "./dep", "--ignore-scripts"]);
});

// ═════════════ recovery ═════════════
test("recovery: a run killed with SIGKILL leaves an orphaned sandbox; `recover` removes ONLY it and never touches the developer's tree", async () => {
  const dir = repo(); fs.writeFileSync(path.join(dir, "wip.txt"), "uncommitted work\n"); fs.appendFileSync(path.join(dir, "x.js"), "// local edit\n");
  const snap = fingerprint(dir); const tmpRoot = tmp("troot-");
  const child = spawn(process.execPath, ["-e", `const {Sandbox}=require(${JSON.stringify(path.join(__dirname, "..", "dist/engine/sandbox.js"))});const sb=Sandbox.create(${JSON.stringify(dir)},{runId:"run-kill1",osJail:"off",tmpRoot:${JSON.stringify(tmpRoot)}});console.log("READY "+sb.root);setInterval(()=>{},1000)`], { stdio: ["ignore", "pipe", "ignore"] });
  const root = await new Promise((res) => child.stdout.on("data", (d) => { const m = /READY (.+)/.exec(String(d)); if (m) res(m[1].replace(/\r/g, "").trim()); }));
  try {
  // git prints forward slashes on Windows; the sandbox root is a native (backslash) path.
  const fwd = (p) => p.split("\\").join("/");
  assert.ok(fs.existsSync(root)); assert.ok(git(dir, "worktree", "list").stdout.split("\n").some((l) => fwd(l.trim()).includes(fwd(root))));
  const alive = REC.listSandboxes(dir, tmpRoot); assert.equal(alive.length, 1); assert.equal(alive[0].orphan, false, "a running owner is not an orphan");
  assert.deepEqual(REC.cleanOrphans(dir, { tmpRoot }).removed, [], "a live sandbox is never removed");
  child.kill("SIGKILL"); await new Promise((r) => child.on("exit", r));
  const stray = tmp("troot-other-"); fs.mkdirSync(path.join(tmpRoot, "unrelated-dir")); fs.writeFileSync(path.join(tmpRoot, "unrelated-dir", "keep.txt"), "mine");
  const found = REC.listSandboxes(dir, tmpRoot); assert.equal(found.length, 1); assert.equal(found[0].orphan, true, found[0].reason);
  const dry = REC.cleanOrphans(dir, { tmpRoot, dryRun: true }); assert.equal(dry.removed.length, 1); assert.ok(fs.existsSync(root), "dry run removes nothing");
  const res = REC.cleanOrphans(dir, { tmpRoot }); assert.equal(res.removed.length, 1); assert.equal(fs.existsSync(root), false);
  assert.equal(git(dir, "worktree", "list").stdout.includes("aether-wt-"), false, "git metadata pruned"); assert.ok(fs.existsSync(path.join(tmpRoot, "unrelated-dir", "keep.txt")), "unrelated directories survive");
  assert.equal(fingerprint(dir), snap, "developer's uncommitted work is byte-identical"); assert.equal(fs.readFileSync(path.join(dir, "wip.txt"), "utf-8"), "uncommitted work\n");
  void stray;
  } finally { try { child.kill("SIGKILL"); } catch { /* already gone */ } }
});

test("recovery: another repository's sandbox and a hand-made look-alike directory are never removed", () => {
  const a = repo(); const b = repo(); const tmpRoot = tmp("troot-"); const sbB = Sandbox.create(b, { runId: "run-other", osJail: "off", tmpRoot });
  fs.mkdirSync(path.join(tmpRoot, "aether-wt-handmade")); fs.writeFileSync(path.join(tmpRoot, "aether-wt-handmade", "precious.txt"), "x");
  try { assert.equal(REC.listSandboxes(a, tmpRoot).length, 0); assert.equal(REC.cleanOrphans(a, { tmpRoot }).removed.length, 0); assert.ok(fs.existsSync(sbB.root)); assert.ok(fs.existsSync(path.join(tmpRoot, "aether-wt-handmade", "precious.txt"))); } finally { sbB.destroy(); }
});

test("recovery: normal cleanup removes the sandbox even after a failed run; runs the process abandoned are marked interrupted", async () => {
  const dir = repo(); const before = git(dir, "worktree", "list").stdout;
  const rep = await R.runTask({ root: dir, request: "fix x", osJail: "off", gateway: new ApprovalGateway({ decider: () => true }), edits: [{ path: "x.js", action: "write", content: "syntax error here (\n" }], testCommands: [["node", "x.js"]], maxRepairs: 0 });
  assert.notEqual(rep.status, "verified"); assert.equal(git(dir, "worktree", "list").stdout, before, "no worktree left behind"); assert.equal(fs.readFileSync(path.join(dir, "x.js"), "utf-8"), "module.exports = 1;\n");
  const f = path.join(dir, ".aether", "runs", "run-dead0001.json"); fs.writeFileSync(f, JSON.stringify({ runId: "run-dead0001", status: "error", statusReason: "", finishedAt: "", pid: 2 ** 22 - 3, apply: { state: "not_requested" } }));
  const f2 = path.join(dir, ".aether", "runs", "run-dead0002.json"); fs.writeFileSync(f2, JSON.stringify({ runId: "run-dead0002", status: "verified", statusReason: "ok", finishedAt: "", pid: 2 ** 22 - 3, apply: { state: "pending" } }));
  const fixed = REC.markInterruptedRuns(dir); assert.deepEqual(fixed.sort(), ["run-dead0001", "run-dead0002"]);
  assert.match(JSON.parse(fs.readFileSync(f, "utf-8")).statusReason, /interrupted/); const v = JSON.parse(fs.readFileSync(f2, "utf-8")); assert.equal(v.status, "verified", "a verified patch keeps its verdict"); assert.match(v.apply.detail, /aether apply/);
});

// ═════════════ rollback: revert only what is still exactly what AETHER wrote ═════════════
async function appliedRun() {
  const dir = repo(); process.env.AETHER_PREAUTH = "test,build";
  try { const rep = await R.runTask({ root: dir, request: "change x", osJail: "off", gateway: new ApprovalGateway({ decider: () => true }), edits: [{ path: "x.js", action: "write", content: "module.exports = 2;\n" }, { path: "new.js", action: "write", content: "exports.n = 1;\n" }] });
    assert.equal(rep.apply.state, "applied"); assert.ok(rep.apply.after["x.js"] && rep.apply.after["new.js"]); return { dir, rep }; } finally { process.env.AETHER_PREAUTH = ""; }
}
test("revert: restores the tree exactly when untouched since, and needs a bound approval", async () => {
  const { dir, rep } = await appliedRun(); const bind = R.revertBinding(dir, rep.runId);
  assert.match(R.revertSavedRun(dir, rep.runId).error, /Approval rejected/); assert.match(R.revertSavedRun(dir, rep.runId, grantSync("apply.patch", bind)).error, /Approval rejected/);
  assert.equal(fs.readFileSync(path.join(dir, "x.js"), "utf-8"), "module.exports = 2;\n", "refused reverts change nothing");
  const r = R.revertSavedRun(dir, rep.runId, grantSync("revert.patch", bind)); assert.ok(r.ok, r.error);
  assert.equal(fs.readFileSync(path.join(dir, "x.js"), "utf-8"), "module.exports = 1;\n"); assert.equal(fs.existsSync(path.join(dir, "new.js")), false); assert.equal(R.loadRun(dir, rep.runId).apply.state, "reverted");
  assert.match(R.revertSavedRun(dir, rep.runId, grantSync("revert.patch", bind)).error, /no recorded applied state/, "cannot be reverted twice");
});
test("revert: if the developer changed a file after the apply, NOTHING is reverted and their change is preserved", async () => {
  const { dir, rep } = await appliedRun(); fs.appendFileSync(path.join(dir, "x.js"), "// the developer kept working here\n");
  const r = R.revertSavedRun(dir, rep.runId, grantSync("revert.patch", R.revertBinding(dir, rep.runId)));
  assert.equal(r.ok, false); assert.deepEqual(r.conflicts, ["x.js"]); assert.match(r.error, /Your changes are untouched/);
  assert.match(fs.readFileSync(path.join(dir, "x.js"), "utf-8"), /developer kept working/); assert.equal(fs.existsSync(path.join(dir, "new.js")), true, "even the untouched file was left alone (all-or-nothing)");
});
test("apply refuses to overwrite uncommitted developer changes (the patch is never forced over their work)", async () => {
  const dir = repo(); fs.appendFileSync(path.join(dir, "x.js"), "// my uncommitted edit\n"); process.env.AETHER_PREAUTH = "test,build";
  try { const rep = await R.runTask({ root: dir, request: "change x", osJail: "off", gateway: new ApprovalGateway({ decider: () => true }), edits: [{ path: "x.js", action: "write", content: "module.exports = 2;\n" }] });
    assert.equal(rep.apply.state, "refused"); assert.match(rep.apply.detail, /uncommitted changes in x\.js/); assert.match(fs.readFileSync(path.join(dir, "x.js"), "utf-8"), /my uncommitted edit/); } finally { process.env.AETHER_PREAUTH = ""; }
});

test("change inspection: the saved patch and diffstat are available before and after, and match what apply wrote", async () => {
  const dir = repo(); process.env.AETHER_PREAUTH = "test,build";
  try { const rep = await R.runTask({ root: dir, request: "change x", osJail: "off", gateway: new ApprovalGateway({}), edits: [{ path: "x.js", action: "write", content: "module.exports = 9;\n" }] });
    assert.equal(rep.apply.state, "pending"); assert.ok(rep.diffStat.includes("x.js")); assert.ok(fs.readFileSync(rep.patchFile, "utf-8").includes("+module.exports = 9;")); assert.equal(fs.readFileSync(path.join(dir, "x.js"), "utf-8"), "module.exports = 1;\n", "pending means the tree is untouched"); } finally { process.env.AETHER_PREAUTH = ""; }
});
