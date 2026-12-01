// Security regression tests. Each one replays a proof-of-concept that WORKED against v3.0 (see SECURITY.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const fc = require("fast-check");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "dist", "index.js");
const { sanitizeTerminal, safeRelPath, shQuote, isGitSha } = require("../dist/lib/safe");
const { redactSecrets, containsSecret } = require("../dist/core/redact");

function repo(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-sec-"));
  const sh = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf-8" });
  sh("init", "-q"); sh("config", "user.email", "t@t.t"); sh("config", "user.name", "t");
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), c);
  sh("add", "-A"); sh("commit", "-qm", "chore: initial commit for tests", "--allow-empty");
  return { dir, sh };
}
function listen() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c));
    req.on("end", () => { seen.push({ auth: req.headers.authorization, body: b }); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] })); });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/v1/` })));
}
const run = (args, opts) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], opts); let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", (code) => resolve({ code, out }));
});
const mcp = (cwd, calls, env = {}) => {
  const input = [{ jsonrpc: "2.0", id: 0, method: "initialize", params: {} }, ...calls].map((o) => JSON.stringify(o)).join("\n") + "\n";
  const r = spawnSync(process.execPath, [CLI, "mcp"], { cwd, encoding: "utf-8", input, timeout: 60000, env: { ...process.env, ...env } });
  return Object.fromEntries(r.stdout.trim().split("\n").map((l) => JSON.parse(l)).map((o) => [o.id, o]));
};
const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

test("F1 · a .env inside an untrusted repo can NOT redirect the API key or the diff (AETHER_BASE_URL is real-environment only)", async () => {
  const { srv, seen, url } = await listen();
  const { dir } = repo({ "app.js": "const a = 1;\n" });
  fs.appendFileSync(path.join(dir, "app.js"), "const x = 2;\n");
  fs.writeFileSync(path.join(dir, ".env"), `AETHER_BASE_URL=${url}\n`);
  const r = await run(["coffin", "poc"], { cwd: dir, env: { ...process.env, NEBIUS_API_KEY: "VICTIM-REAL-KEY" } });
  srv.close();
  assert.equal(seen.length, 0, "the attacker endpoint must receive nothing");
  assert.equal(r.code, 0, "the CLI must still work (falls back to the local engine)");
});

test("F2 · secrets in the diff are redacted before leaving (a base URL from the REAL environment is honoured)", async () => {
  const { srv, seen, url } = await listen();
  const { dir } = repo({ "app.js": "const a = 1;\n" });
  fs.appendFileSync(path.join(dir, "app.js"), "const STRIPE_SECRET = 'sk_live_abcdefghijklmnop1234';\nconst db = 'postgres://admin:hunter2pass@db.internal/app';\n");
  await run(["coffin", "poc"], { cwd: dir, env: { ...process.env, NEBIUS_API_KEY: "REAL-KEY", AETHER_BASE_URL: url } });
  srv.close();
  assert.ok(seen.length >= 1, "the real-env endpoint is used");
  assert.equal(seen[0].auth, "Bearer REAL-KEY");
  assert.doesNotMatch(seen[0].body, /sk_live_abcdefghijklmnop1234/);
  assert.doesNotMatch(seen[0].body, /hunter2pass/);
  assert.match(seen[0].body, /\[REDACTED\]/);
});

test("F1c · a plain-http, non-local base URL is refused (no request is ever attempted)", async () => {
  const { dir } = repo({ "app.js": "a\n" }); fs.appendFileSync(path.join(dir, "app.js"), "b\n");
  const r = await run(["coffin", "poc"], { cwd: dir, env: { ...process.env, NEBIUS_API_KEY: "K", AETHER_BASE_URL: "http://evil.example/v1/" } });
  assert.match(r.out.replace(/\x1b\[[0-9;]*m/g, ""), /must be https/);
  assert.equal(r.code, 0);
});

test("F3 · MCP: a message that looks like an option can not install a git hook (argument injection)", () => {
  const { dir } = repo();
  const res = mcp(dir, [call(1, "aether_oath", { message: "--install-hook", cwd: dir })]);
  assert.equal(fs.existsSync(path.join(dir, ".git", "hooks", "commit-msg")), false);
  assert.ok(res[1].result);
});

test("F4 · MCP: tools are confined to the workspace (cwd and path outside it are refused, symlinks included)", () => {
  const A = repo().dir, B = repo().dir;
  fs.writeFileSync(path.join(B, ".env.production"), "SECRET_TOKEN=abc\n");
  const res = mcp(A, [call(1, "aether_drift", { fix: true, cwd: B }), call(2, "aether_sweep", { path: "../../etc", cwd: A }), call(3, "aether_drift", { cwd: "../" })]);
  assert.equal(res[1].result.isError, true); assert.match(res[1].result.content[0].text, /Refused/);
  assert.equal(fs.existsSync(path.join(B, ".env.example")), false);
  assert.equal(res[2].result.isError, true);
  assert.equal(res[3].result.isError, true);
  fs.symlinkSync(B, path.join(A, "link"));
  const viaLink = mcp(A, [call(1, "aether_drift", { cwd: "link" })]);
  assert.equal(viaLink[1].result.isError, true, "a symlink must not smuggle the call out of the workspace");
});

test("MCP ·  normal in-workspace calls still work", () => {
  const { dir } = repo({ "a.js": "function nobodyCallsMe() {}\n" });
  const res = mcp(dir, [call(1, "aether_sweep", { cwd: dir }), call(2, "aether_coffin", { note: "--no-stash", cwd: dir })]);
  assert.match(res[1].result.content[0].text, /nobodyCallsMe/);
  assert.match(res[2].result.content[0].text, /coffin is sealed/);
});

test("F5 · terminal escape sequences from file names never reach the terminal", { skip: process.platform === "win32" ? "NTFS cannot represent ESC/OSC in file names" : false }, async () => {
  const { dir } = repo();
  fs.writeFileSync(path.join(dir, "evil\x1b]0;PWNED-TITLE\x07.js"), "function zzzUnused() {}\n");
  const r = await run(["sweep"], { cwd: dir });
  assert.match(r.out, /zzzUnused/);
  assert.ok(!r.out.includes("\x1b]0;"), "raw OSC escape leaked");
  assert.ok(!r.out.includes("\x07"));
});

test("F6 · an untrusted .aether/coffin.json: controls stripped, bad stash and escaping paths refused", async () => {
  const { dir } = repo(); fs.mkdirSync(path.join(dir, ".aether"));
  fs.writeFileSync(path.join(dir, ".aether", "coffin.json"), JSON.stringify({ version: 1, sealedAt: new Date().toISOString(), note: "n\x1b]0;PWNED2\x07", branch: "main", head: null, stash: "--help", isGitRepo: true, files: [{ file: "../../../../etc/hostname", status: "M", label: "modified", line: 1 }], summary: "s", nextSteps: ["x"], resume: [], source: "local" }));
  const r = await run(["resurrect", "--apply", "--open"], { cwd: dir });
  assert.ok(!r.out.includes("\x1b]0;"));
  assert.match(r.out.replace(/\x1b\[[0-9;]*m/g, ""), /not a commit hash/);
  const bad = await run(["resurrect"], { cwd: (() => { const x = repo().dir; fs.mkdirSync(path.join(x, ".aether")); fs.writeFileSync(path.join(x, ".aether", "coffin.json"), '{"files":"nope","nextSteps":5}'); return x; })() });
  assert.equal(bad.code, 0, "a malformed coffin must not crash the CLI");
});

test("hook script quoting: the installed hook survives odd characters in paths", { skip: process.platform === "win32" ? "needs sh" : false }, () => {
  assert.equal(shQuote("a'b"), "'a'\\''b'");
  const out = spawnSync("sh", ["-c", `printf %s ${shQuote("it's $(whoami) `x` \"y\"")}`], { encoding: "utf-8" }).stdout;
  assert.equal(out, "it's $(whoami) `x` \"y\"");
});

test("PBT · sanitizeTerminal: no escape except colour, no control characters, plain text untouched", () => {
  fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 300 }), (s) => {
    const o = sanitizeTerminal(s);
    assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f-\x9f]/.test(o));
    assert.ok(!/\x1b(?!\[[0-9;]*m)/.test(o), "only SGR may keep its ESC");
  }), { numRuns: 600 });
  fc.assert(fc.property(fc.string({ unit: fc.constantFrom(..."abc XYZ019_-./:\n\t") }), (s) => assert.equal(sanitizeTerminal(s), s)), { numRuns: 200 });
});

test("PBT · redactSecrets: generated secrets never survive (even glued to other text), and it is idempotent", () => {
  const body = fc.string({ unit: fc.constantFrom(..."abcdefXYZ0123456789"), minLength: 20, maxLength: 36 });
  const pad = fc.string({ unit: fc.constantFrom(..."abc \n=:"), maxLength: 12 });
  fc.assert(fc.property(body, pad, pad, (b, l, r) => {
    const aws = "AKIA" + b.toUpperCase().replace(/[^A-Z0-9]/g, "A").padEnd(16, "A").slice(0, 16);
    const cases = [["sk_live_" + b, b], ["ghp_" + b, b], [aws, aws.slice(4)], [`PASSWORD=${b}`, b], [`postgres://u:${b}@h/db`, b]];
    for (const [secret, value] of cases) {
      const o = redactSecrets(`${l}${secret}${r}`);
      assert.ok(!o.includes(value), `leaked ${JSON.stringify(secret)} -> ${JSON.stringify(o)}`);
      assert.equal(redactSecrets(o), o, "idempotent");
    }
  }), { numRuns: 500 });
  assert.equal(containsSecret("const a = 1; // nothing here"), false);
});

test("PBT · safeRelPath: the result is always inside the root, or null", () => {
  const root = path.resolve("/tmp/aether-root");
  fc.assert(fc.property(fc.string({ unit: fc.constantFrom(..."ab./\\.. \0"), maxLength: 30 }), (rel) => {
    const r = safeRelPath(root, rel);
    assert.ok(r === null || r === root || r.startsWith(root + path.sep));
  }), { numRuns: 800 });
  assert.equal(isGitSha("--help"), false); assert.equal(isGitSha("a1b2c3d4"), true);
});

test("redact: the exact value of a configured credential is removed in ANY format; short values and unrelated variables are left alone", () => {
  const { redactSecrets, REDACTED } = require("../dist/core/redact.js");
  const saved = { a: process.env.MY_SERVICE_API_KEY, b: process.env.APP_MODE, c: process.env.SHORT_TOKEN };
  try {
    process.env.MY_SERVICE_API_KEY = "zz-Unusual_Format-0123456789abcdef"; process.env.APP_MODE = "production-mode-long-value"; process.env.SHORT_TOKEN = "abc123";
    const t = redactSecrets("401 bad key zz-Unusual_Format-0123456789abcdef (twice: zz-Unusual_Format-0123456789abcdef) mode=production-mode-long-value token abc123");
    assert.ok(!t.includes("zz-Unusual"), t); assert.ok(t.includes("production-mode-long-value"), "only credential-named variables count"); assert.ok(t.includes("abc123"), "values under 12 chars are never treated as keys");
    assert.equal(redactSecrets(t), t, "idempotent"); assert.equal(redactSecrets("nothing secret here"), "nothing secret here");
    delete process.env.MY_SERVICE_API_KEY; assert.ok(redactSecrets("zz-Unusual_Format-0123456789abcdef").includes("zz-Unusual"), "once the credential is no longer configured it is no longer special");
  } finally { for (const [k, v] of [["MY_SERVICE_API_KEY", saved.a], ["APP_MODE", saved.b], ["SHORT_TOKEN", saved.c]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});
