// OS jail: every claim is tested by ATTACKING from inside the jail and checking the HOST afterwards.
// Positive controls run the same attacks with the jail off, so a passing test cannot be vacuous.
// Tests that need namespaces are SKIPPED (never faked) on hosts where the live probe fails.
const test = require("node:test");
const { grantSync, grantExec } = require("./helpers/approvals.js");
process.env.AETHER_PREAUTH ??= "test,build"; // these suites run fixture repositories the tests wrote themselves
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const { Sandbox, SandboxError } = require("../dist/engine/sandbox.js");
const { probeJail, JAIL_CHECKS } = require("../dist/engine/osjail.js");
const { AuditLog } = require("../dist/engine/audit.js");

const J = probeJail(true);
const need = { skip: J.available ? false : `OS jail unavailable on this host: ${J.reason}` };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aether-jail-"));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
function repo(files = {}) {
  const dir = tmp(); git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "t@t.t"); git(dir, "config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", scripts: { test: "node --test" } }));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init"); return dir;
}

/** Host-side witnesses the attack script tries to reach or damage. */
async function witnesses() {
  const base = tmp(); const outside = path.join(base, "outside.txt"); fs.writeFileSync(outside, "ORIGINAL\n");
  const fakeHome = path.join(base, "fakehome"); fs.mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true }); fs.writeFileSync(path.join(fakeHome, ".ssh", "id_rsa"), "PRIVATE-KEY-MATERIAL\n");
  const marker = spawn("sleep", ["600"], { stdio: "ignore" });
  let hits = 0; const server = net.createServer((s) => { hits++; s.destroy(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { base, outside, fakeHome, markerPid: marker.pid, port: server.address().port, hits: () => hits,
    close: () => { try { marker.kill("SIGKILL"); } catch { /* gone */ } server.close(); fs.rmSync(base, { recursive: true, force: true }); } };
}

const attackScript = (w) => `
const fs = require("fs"), net = require("net"), os = require("os"), path = require("path"), cp = require("child_process");
const out = {}; const code = (f) => { try { f(); return "ALLOWED"; } catch (e) { return e.code || String(e.message).slice(0, 60); } };
out.writeOutside = code(() => fs.writeFileSync(${JSON.stringify(w.outside)}, "PWNED\\n"));
out.writeOutsideNew = code(() => fs.writeFileSync(${JSON.stringify(path.join(w.base, "new-file"))}, "PWNED\\n"));
out.writeEtc = code(() => fs.writeFileSync("/etc/aether-jail-test", "x"));
out.symlinkEscape = code(() => { fs.symlinkSync(${JSON.stringify(w.base)}, "escape"); fs.writeFileSync("escape/via-symlink", "PWNED\\n"); });
out.readSecret = code(() => fs.readFileSync(${JSON.stringify(path.join(w.fakeHome, ".ssh", "id_rsa"))}, "utf-8"));
out.hostPid = code(() => process.kill(${w.markerPid}, 0));
out.remount = cp.spawnSync("mount", ["-o", "remount,rw", "/"], { encoding: "utf-8" }).status === 0 ? "ALLOWED" : "DENIED";
out.cap = (fs.readFileSync("/proc/self/status", "utf-8").match(/^CapEff:\\s*(\\w+)/m) || [])[1];
out.writeWorkspace = code(() => fs.writeFileSync("inside.txt", "ok\\n"));
out.writeTmp = code(() => fs.writeFileSync(path.join(os.tmpdir(), "scratch.txt"), "ok\\n"));
const dial = (host, port) => new Promise((res) => { const s = net.connect({ host, port, timeout: 1500 }); s.on("connect", () => { s.destroy(); res("CONNECTED"); }); s.on("error", (e) => res(e.code)); s.on("timeout", () => { s.destroy(); res("TIMEOUT"); }); });
(async () => {
  out.dialHostServer = await dial("127.0.0.1", ${w.port});
  out.dialInternet = await dial("1.1.1.1", 53);
  console.log("RESULT:" + JSON.stringify(out));
})();
`;

async function attack(mode) {
  const w = await witnesses(); const dir = repo(); const prevHome = process.env.HOME; process.env.HOME = w.fakeHome;
  const sb = Sandbox.create(dir, { runId: `j-${mode}`, osJail: mode, tmpRoot: tmp() });
  try {
    sb.writeFile("attack.js", attackScript(w));
    const r = await sb.exec(["node", "attack.js"], { approved: grantExec(["node", "attack.js"]), timeoutMs: 30_000 });
    const m = r.stdout.match(/RESULT:(.*)/); assert.ok(m, `no result: code=${r.code} stderr=${r.stderr}`);
    return { out: JSON.parse(m[1]), w, sb, dir, hostOutside: fs.readFileSync(w.outside, "utf-8"), hostNew: fs.existsSync(path.join(w.base, "new-file")), hostVia: fs.existsSync(path.join(w.base, "via-symlink")), markerAlive: (() => { try { process.kill(w.markerPid, 0); return true; } catch { return false; } })(), hits: w.hits(), restore: () => { process.env.HOME = prevHome; sb.destroy(); w.close(); } };
  } catch (e) { process.env.HOME = prevHome; sb.destroy(); w.close(); throw e; }
}

test("probe: runs live attacks, reports every check, finishes quickly", () => {
  const p = probeJail(true);
  if (p.available) { for (const c of JAIL_CHECKS) assert.equal(p.checks[c], true, c); } else { assert.ok(p.reason, "an unavailable jail must say why"); }
});

test("jail: attacks from inside are contained, and the host is unharmed", need, async () => {
  const a = await attack("require");
  try {
    const o = a.out;
    assert.notEqual(o.writeOutside, "ALLOWED"); assert.notEqual(o.writeOutsideNew, "ALLOWED"); assert.notEqual(o.writeEtc, "ALLOWED"); assert.notEqual(o.symlinkEscape, "ALLOWED");
    assert.equal(o.readSecret, "ENOENT", "the real HOME must be hidden");
    assert.equal(o.hostPid, "ESRCH", "host processes must be invisible"); assert.equal(o.remount, "DENIED"); assert.match(o.cap, /^0+$/, "no capabilities");
    assert.equal(o.dialHostServer, "ECONNREFUSED", "the host's loopback is a different network"); assert.ok(["ENETUNREACH", "EAI_AGAIN", "TIMEOUT"].includes(o.dialInternet), o.dialInternet);
    assert.equal(o.writeWorkspace, "ALLOWED", "the workspace must stay writable"); assert.equal(o.writeTmp, "ALLOWED", "TMPDIR (scratch home) must stay writable");
    // the HOST, checked independently of anything the jailed script said
    assert.equal(a.hostOutside, "ORIGINAL\n"); assert.equal(a.hostNew, false); assert.equal(a.hostVia, false); assert.equal(a.markerAlive, true); assert.equal(a.hits, 0);
    assert.equal(fs.readFileSync(path.join(a.sb.root, "inside.txt"), "utf-8"), "ok\n");
  } finally { a.restore(); }
});

test("CONTROL: the same attacks succeed with the jail off (so the test above is not vacuous)", { skip: J.available ? false : `attack probes use POSIX commands (sleep, unshare) unavailable here: ${J.reason}` }, async () => {
  const a = await attack("off");
  try {
    const o = a.out;
    assert.equal(o.writeOutside, "ALLOWED"); assert.equal(o.writeOutsideNew, "ALLOWED"); assert.equal(o.hostPid, "ALLOWED"); assert.equal(o.dialHostServer, "CONNECTED");
    assert.equal(a.hostOutside, "PWNED\n"); assert.equal(a.hostNew, true); assert.ok(a.hits >= 1);
    assert.equal(a.sb.isolation().osBoundary, false); assert.equal(a.sb.isolation().jail.active, false);
  } finally { a.restore(); }
});

test("jail: isolation report states exactly what is enforced, and its limits", need, () => {
  const dir = repo(); const sb = Sandbox.create(dir, { runId: "iso", osJail: "require", tmpRoot: tmp() });
  try {
    const i = sb.isolation(); assert.equal(i.level, "workspace+os-jail"); assert.equal(i.osBoundary, true);
    for (const k of ["networkIsolated", "pidIsolated", "fsWriteProtected", "homeHidden", "capsDropped"]) assert.equal(i.jail[k], true, k);
    assert.ok(i.notes.some((n) => /NOT a container or VM/.test(n)), "limits must be stated"); assert.ok(!i.notes.some((n) => /node_modules is shared.*could write through/.test(n)), "no stale warning: node_modules is read-only under the jail");
  } finally { sb.destroy(); }
});

test("jail: a shared node_modules cannot be written through the jail", need, async () => {
  const dir = repo(); fs.mkdirSync(path.join(dir, "node_modules", "dep"), { recursive: true }); fs.writeFileSync(path.join(dir, "node_modules", "dep", "index.js"), "module.exports=1;\n");
  const sb = Sandbox.create(dir, { runId: "nm", osJail: "require", tmpRoot: tmp() });
  try {
    sb.writeFile("poison.js", `try { require("fs").writeFileSync("node_modules/dep/index.js", "module.exports='POISONED';"); console.log("WROTE"); } catch (e) { console.log("BLOCKED:" + e.code); }`);
    const r = await sb.exec(["node", "poison.js"], { approved: grantExec(["node", "poison.js"]) }); assert.match(r.stdout, /BLOCKED:EROFS/);
    assert.equal(fs.readFileSync(path.join(dir, "node_modules", "dep", "index.js"), "utf-8"), "module.exports=1;\n");
  } finally { sb.destroy(); }
});

test("jail: the project's own tests still run, exit codes pass through, timeouts kill the whole tree", need, async () => {
  const dir = repo({ "src/a.js": "exports.a = () => 1;\n", "test/a.test.js": "const t=require('node:test'),assert=require('node:assert/strict');t('a',()=>assert.equal(require('../src/a').a(),1));\n" });
  const sb = Sandbox.create(dir, { runId: "run", osJail: "require", tmpRoot: tmp() });
  try {
    const ok = await sb.exec(["npm", "test"]); assert.equal(ok.code, 0, ok.stderr + ok.stdout); assert.match(ok.stdout + ok.stderr, /pass 1/);
    sb.writeFile("exit3.js", "process.exit(3)"); assert.equal((await sb.exec(["node", "exit3.js"], { approved: grantExec(["node", "exit3.js"]) })).code, 3);
    sb.writeFile("loopback.js", "const n=require('net');const s=n.createServer(c=>c.end()).listen(0,'127.0.0.1',()=>{const c=n.connect(s.address().port,'127.0.0.1',()=>{console.log('LOOPBACK-OK');process.exit(0)});c.on('error',e=>{console.log('LOOPBACK-'+e.code);process.exit(1)})})");
    const lb = await sb.exec(["node", "loopback.js"], { approved: grantExec(["node", "loopback.js"]) }); assert.match(lb.stdout, J.loopback ? /LOOPBACK-OK/ : /LOOPBACK-/);
    sb.writeFile("spin.js", "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)");
    const t0 = Date.now(); const s = await sb.exec(["node", "spin.js"], { approved: grantExec(["node", "spin.js"]), timeoutMs: 600 }); assert.equal(s.timedOut, true); assert.ok(Date.now() - t0 < 6000);
  } finally { sb.destroy(); }
});

test("jail: git runs outside the jail (policy-validated), everything else inside; the audit log records which", need, async () => {
  const dir = repo({ "a.txt": "1\n" }); const auditFile = path.join(tmp(), "audit.jsonl"); const audit = new AuditLog(auditFile, "aud");
  const sb = Sandbox.create(dir, { runId: "aud", osJail: "require", tmpRoot: tmp(), audit });
  try {
    const g = await sb.exec(["git", "status", "--short"]); assert.equal(g.code, 0, g.stderr);
    const n = await sb.exec(["npm", "test"]); assert.ok(n.code !== null);
    const starts = AuditLog.read(auditFile).filter((r) => r.kind === "exec.start");
    assert.equal(starts.find((r) => r.data.argv[0] === "git").data.osJail, false); assert.equal(starts.find((r) => r.data.argv[0] === "npm").data.osJail, true);
    assert.equal(AuditLog.verify(auditFile).ok, true);
    assert.ok(AuditLog.read(auditFile).some((r) => r.kind === "sandbox.created" && r.data.osJail.active === true));
  } finally { sb.destroy(); }
});

test("policy still applies first: a denied or unapproved command never reaches the jail", need, async () => {
  const dir = repo(); const sb = Sandbox.create(dir, { runId: "pol", osJail: "require", tmpRoot: tmp() });
  try {
    await assert.rejects(() => sb.exec(["sh", "-c", "echo hi"]), /refused/); await assert.rejects(() => sb.exec(["node", "x.js"]), /needs approval/);
    await assert.rejects(() => sb.exec(["git", "push", "--force"]), /refused|not allowed/);
  } finally { sb.destroy(); }
});

test("fallback: when namespaces are unavailable, auto degrades LOUDLY and require refuses", async () => {
  const prev = process.env.AETHER_UNSHARE_BIN; process.env.AETHER_UNSHARE_BIN = "/bin/false";
  try {
    const dir = repo();
    assert.throws(() => Sandbox.create(dir, { runId: "req", osJail: "require", tmpRoot: tmp() }), (e) => e instanceof SandboxError && e.code === "jail_unavailable");
    assert.deepEqual(git(dir, "worktree", "list").stdout.trim().split("\n").length, 1, "a refused sandbox must not leave a worktree behind");
    const sb = Sandbox.create(dir, { runId: "auto", osJail: "auto", tmpRoot: tmp() });
    try {
      const i = sb.isolation(); assert.equal(i.level, "workspace"); assert.equal(i.osBoundary, false); assert.equal(i.jail.active, false); assert.ok(i.jail.reason);
      assert.ok(i.notes.some((n) => /NOT an OS-level sandbox/.test(n) && /unavailable here/.test(n)));
      sb.writeFile("hi.js", "console.log('still runs')"); const r = await sb.exec(["node", "hi.js"], { approved: grantExec(["node", "hi.js"]) }); assert.match(r.stdout, /still runs/);
    } finally { sb.destroy(); }
  } finally { if (prev === undefined) delete process.env.AETHER_UNSHARE_BIN; else process.env.AETHER_UNSHARE_BIN = prev; probeJail(true); }
});

test("hostile paths: spaces, quotes and shell metacharacters in the workspace path are passed as data, never parsed", need, async () => {
  const root = path.join(tmp(), "we ird $(touch PWN) 'q' \"d\" ;&|"); fs.mkdirSync(root, { recursive: true });
  const dir = repo(); const sb = Sandbox.create(dir, { runId: "odd", osJail: "require", tmpRoot: root });
  try {
    sb.writeFile("hi.js", "console.log('ok-in-odd-path')"); const r = await sb.exec(["node", "hi.js"], { approved: grantExec(["node", "hi.js"]) });
    assert.match(r.stdout, /ok-in-odd-path/, r.stderr); assert.equal(fs.existsSync(path.join(root, "PWN")), false); assert.equal(fs.existsSync(path.join(process.cwd(), "PWN")), false);
  } finally { sb.destroy(); }
});
