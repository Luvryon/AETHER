// P6: the local dashboard server and the MCP server. Both sit on the same AetherService; neither may bypass approvals.
const test = require("node:test");
process.env.AETHER_PREAUTH ??= "test,build"; // fixture repositories written by these tests; the OS jail may be unavailable on CI
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn, spawnSync } = require("child_process");

process.env.AETHER_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "aether-home-"));
const { startServer } = require("../dist/server/index.js");
const { ScriptedProvider, NoProvider } = require("../dist/engine/provider.js");

const CLI = path.join(__dirname, "..", "dist", "index.js");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aether-if-"));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
const write = (dir, f, c = "x\n") => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
const until = async (fn, ms = 30000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 100)); } };

const CART_BUG = "function total(items) {\n  return items.reduce((a, b) => a + b.price, 0);\n}\nmodule.exports = { total };\n";
const CART_OK = "function total(items) {\n  return items.reduce((a, b) => a + b.price * b.qty, 0);\n}\nmodule.exports = { total };\n";
const FIXTURE = {
  "package.json": JSON.stringify({ name: "fx", scripts: { test: "node --test" } }), "src/cart.js": CART_BUG,
  "test/cart.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { total } = require('../src/cart');\ntest('total multiplies price by quantity', () => { assert.equal(total([{ price: 2, qty: 3 }]), 6); });\n",
};
function world(files = FIXTURE) {
  const base = tmp(); const bare = path.join(base, "remote.git"); git(base, "init", "-q", "--bare", "-b", "main", bare);
  const dir = path.join(base, "work"); fs.mkdirSync(dir); git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "t@t.t"); git(dir, "config", "user.name", "t");
  for (const [f, c] of Object.entries(files)) write(dir, f, c);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: initial commit for tests"); git(dir, "remote", "add", "origin", bare); git(dir, "push", "-q", "-u", "origin", "main");
  return { base, bare, dir, sh: (...a) => git(dir, ...a), remoteRef: (r) => git(bare, "rev-parse", "--verify", "-q", r).stdout.trim() };
}
const smart = () => { let n = 0; return new ScriptedProvider((sys) => {
  if (/You investigate/.test(sys)) return JSON.stringify({ summary: "ignores qty", suspects: [{ file: "src/cart.js", reason: "x" }] });
  if (/engineering planner/.test(sys)) return "no plan";
  if (/implementer/.test(sys)) { n++; return JSON.stringify({ edits: [{ path: "src/cart.js", action: "write", content: n === 1 ? CART_BUG.replace("b.price, 0", "b.price * 2, 0") : CART_OK }], notes: "use qty" }); }
  return null;
}); };

// raw http helper (lets us forge Host / Origin headers, which fetch() forbids)
function call(srv, method, urlPath, { token = srv.token, headers = {}, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers }; if (token !== null) h.authorization = `Bearer ${token}`; if (host) h.host = host;
    let payload; if (body !== undefined) { payload = typeof body === "string" ? body : JSON.stringify(body); h["content-type"] ??= "application/json"; h["content-length"] = Buffer.byteLength(payload); }
    const req = http.request({ host: "127.0.0.1", port: srv.port, method, path: urlPath, headers: h }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => { let json = null; try { json = JSON.parse(b); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, text: b, json }); }); });
    req.on("error", reject); if (payload !== undefined) req.write(payload); req.end();
  });
}

// ───────────────────────────── server: transport security ─────────────────────────────
test("server: loopback only, bearer token on every API call (missing, wrong, prefix and empty tokens are rejected)", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: new NoProvider() });
  try {
    assert.ok(srv.url.startsWith("http://127.0.0.1:")); assert.equal(srv.token.length, 64);
    for (const t of [null, "", "wrong", srv.token.slice(0, 63), srv.token + "x", "Bearer"]) assert.equal((await call(srv, "GET", "/api/health", { token: t })).status, 401, String(t));
    assert.equal((await call(srv, "GET", "/api/health", { token: null, headers: { authorization: srv.token } })).status, 401, "the Bearer scheme is required");
    const ok = await call(srv, "GET", "/api/health"); assert.equal(ok.status, 200); assert.equal(ok.json.ok, true); assert.match(ok.json.isolation, /NOT an OS-level sandbox|NOT a container or VM/); assert.equal(ok.json.osJail.available, /OS jail \(/.test(ok.json.isolation)); assert.equal(ok.json.provider.available, false);
    assert.equal(ok.headers["x-content-type-options"], "nosniff"); assert.equal(ok.headers["cache-control"], "no-store");
    assert.equal((await call(srv, "GET", "/api/nope")).status, 404); assert.equal((await call(srv, "DELETE", "/api/health")).status, 404);
  } finally { await srv.close(); }
});
test("server: Host and Origin allowlists (DNS rebinding and cross-site requests), explicit CORS opt-in, preflight", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: new NoProvider(), allowOrigins: ["http://localhost:5173"] });
  try {
    for (const host of ["evil.example", `evil.example:${srv.port}`, "127.0.0.1", `127.0.0.1.evil.example:${srv.port}`, "0.0.0.0:" + srv.port]) assert.equal((await call(srv, "GET", "/api/health", { host })).status, 403, host);
    assert.equal((await call(srv, "GET", "/api/health", { host: `localhost:${srv.port}` })).status, 200);
    const bad = await call(srv, "GET", "/api/health", { headers: { origin: "http://evil.example" } }); assert.equal(bad.status, 403); assert.equal(bad.json.error.code, "bad_origin"); assert.equal(bad.headers["access-control-allow-origin"], undefined);
    assert.equal((await call(srv, "GET", "/api/health", { headers: { origin: "null" } })).status, 403);
    const good = await call(srv, "GET", "/api/health", { headers: { origin: "http://localhost:5173" } }); assert.equal(good.status, 200); assert.equal(good.headers["access-control-allow-origin"], "http://localhost:5173"); assert.equal(good.headers.vary, "Origin");
    const wrong = await call(srv, "GET", "/api/health", { token: "nope", headers: { origin: "http://localhost:5173" } }); assert.equal(wrong.status, 401); assert.equal(wrong.headers["access-control-allow-origin"], "http://localhost:5173", "errors are readable by the allowed origin");
    const pre = await call(srv, "OPTIONS", "/api/runs", { token: null, headers: { origin: "http://localhost:5173", "access-control-request-method": "POST" } }); assert.equal(pre.status, 204); assert.match(pre.headers["access-control-allow-headers"], /authorization/);
    assert.equal((await call(srv, "OPTIONS", "/api/runs", { token: null, headers: { origin: "http://evil.example" } })).status, 403);
    assert.equal((await call(srv, "GET", "/api/health", { headers: { origin: srv.url } })).status, 200, "same-origin is allowed");
  } finally { await srv.close(); }
  await assert.rejects(() => startServer({ root: w.dir, allowOrigins: ["*"] }), /unsupported origin|not a URL/); await assert.rejects(() => startServer({ root: w.dir, allowOrigins: ["javascript:alert(1)"] }), /unsupported origin/);
});
test("server: body rules — JSON only, ≤ 1 MB, schema-validated, unknown fields rejected", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: new NoProvider() });
  try {
    assert.equal((await call(srv, "POST", "/api/git/stage", { body: "all=true", headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal((await call(srv, "POST", "/api/git/stage", { body: "all=true", headers: { "content-type": "application/x-www-form-urlencoded" } })).status, 415, "form posts (classic CSRF) are refused");
    assert.equal((await call(srv, "POST", "/api/git/stage", { body: "{not json" })).status, 400);
    const big = await call(srv, "POST", "/api/runs", { body: JSON.stringify({ request: "x".repeat(1_100_000) }) }).catch((e) => ({ status: "reset:" + e.code })); assert.ok(big.status === 413 || String(big.status).startsWith("reset"), String(big.status));
    for (const [url, body, re] of [["/api/git/stage", { all: "yes" }, /true or false/], ["/api/git/stage", { paths: "src" }, /array/], ["/api/git/stage", { paths: [1] }, /string/], ["/api/git/stage", { evil: 1 }, /unknown argument/], ["/api/git/branch", { name: "x" }, /"mode" is required/], ["/api/git/branch", { name: "x", mode: "force" }, /one of/], ["/api/runs", { request: "ab" }, /empty|required/], ["/api/runs", { request: "fix it", max_repairs: 99 }, /<= 5/], ["/api/runs", { request: "fix it", max_repairs: 1.5 }, /integer/], ["/api/approvals/abc", { decision: "yes" }, /one of/], ["/api/git/commit", { message: "x".repeat(2001) }, /longer than/], ["/api/git/push", { remote: "a\u0000b" }, /NUL/]]) { const r = await call(srv, "POST", url, { body }); assert.equal(r.status, 400, url + JSON.stringify(body)); assert.match(r.json.error.message, re); }
  } finally { await srv.close(); }
});
test("server: repeated authentication failures lock the API (even for the right token) for a while", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: new NoProvider() });
  try { for (let i = 0; i < 20; i++) await call(srv, "GET", "/api/health", { token: "bad" + i }); const locked = await call(srv, "GET", "/api/health"); assert.equal(locked.status, 429); assert.equal(locked.headers["retry-after"], "60"); } finally { await srv.close(); }
});
test("server: static dashboard — SPA fallback, no traversal, GET only, no token needed for assets, no data leak", async () => {
  const w = world(); const dist = tmp(); write(dist, "index.html", "<!doctype html><title>dash</title>"); write(dist, "assets/app.js", "console.log(1)"); const secret = path.join(path.dirname(dist), "secret.txt"); fs.writeFileSync(secret, "TOP SECRET");
  const srv = await startServer({ root: w.dir, provider: new NoProvider(), staticDir: dist });
  try {
    const idx = await call(srv, "GET", "/", { token: null }); assert.equal(idx.status, 200); assert.match(idx.text, /dash/); assert.match(idx.headers["content-security-policy"], /frame-ancestors 'none'/);
    assert.match((await call(srv, "GET", "/dashboard", { token: null })).text, /dash/, "extension-less routes fall back to index.html");
    assert.equal((await call(srv, "GET", "/assets/app.js", { token: null })).headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal((await call(srv, "GET", "/missing.js", { token: null })).status, 404);
    for (const p of ["/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt", "/..%5csecret.txt", "/%00", "/%zz"]) { const r = await call(srv, "GET", p, { token: null }); assert.ok(!r.text.includes("TOP SECRET"), p); }
    assert.equal((await call(srv, "POST", "/index.html", { token: null, body: {} })).status, 405);
    fs.symlinkSync(secret, path.join(dist, "link.txt")); assert.ok(!(await call(srv, "GET", "/link.txt", { token: null })).text.includes("TOP SECRET"), "symlinks out of the static dir are not followed");
  } finally { await srv.close(); }
  const none = await startServer({ root: w.dir, provider: new NoProvider(), staticDir: null }); try { assert.match((await call(none, "GET", "/", { token: null })).text, /API is under \/api/); } finally { await none.close(); }
});

// ───────────────────────────── server: engine routes ─────────────────────────────
test("server: skipSensitive stages everything EXCEPT secret-class files and reports what it left out; it is never an override", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: new NoProvider() });
  const staged = () => w.sh("diff", "--cached", "--name-only").stdout.trim().split("\n").filter(Boolean).sort();
  try {
    write(w.dir, "src/a.ts"); write(w.dir, "src/b.ts"); write(w.dir, ".env", "TOKEN=abcdefghij\n"); write(w.dir, "id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----\nx\n-----END OPENSSH PRIVATE KEY-----\n");
    const r = await call(srv, "POST", "/api/git/stage", { body: { all: true, skipSensitive: true } });
    assert.equal(r.json.ok, true); assert.deepEqual(r.json.staged.sort(), ["src/a.ts", "src/b.ts"]); assert.deepEqual(r.json.skipped.map((x) => x.path).sort(), [".env", "id_rsa"]); assert.ok(r.json.skipped.every((x) => x.why));
    assert.deepEqual(staged(), ["src/a.ts", "src/b.ts"], "the secrets must be absent from the index");
    // with nothing but secrets left, it refuses and says so instead of staging them
    const again = await call(srv, "POST", "/api/git/stage", { body: { all: true, skipSensitive: true } }); assert.equal(again.json.ok, false); assert.match(again.json.error, /Nothing to stage except secret-class files/); assert.deepEqual(staged(), ["src/a.ts", "src/b.ts"]);
    // skipSensitive does not weaken explicit requests: naming a secret path is still refused, and without `all` the flag has no effect
    const named = await call(srv, "POST", "/api/git/stage", { body: { paths: [".env"], skipSensitive: true } }); assert.equal(named.json.ok, false); assert.match(named.json.error, /secret-class/);
    assert.ok(!staged().includes(".env") && !staged().includes("id_rsa"));
    assert.equal((await call(srv, "POST", "/api/git/stage", { body: { all: true, skipSensitive: "yes" } })).status, 400, "typed: must be a boolean");
  } finally { await srv.close(); w.done?.(); }
});

test("server: git workflow through the API — stage, commit and push each need an approval decided by the API user", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: new NoProvider() });
  try {
    write(w.dir, "src/a.ts"); write(w.dir, ".env", "TOKEN=abcdefghij\n"); const head = w.sh("rev-parse", "HEAD").stdout;
    const st = await call(srv, "GET", "/api/git/status"); assert.equal(st.json.branch, "main"); assert.equal(st.json.untracked.length, 2);
    const sens = await call(srv, "POST", "/api/git/stage", { body: { all: true } }); assert.equal(sens.json.ok, false); assert.match(sens.json.error, /secret-class/); assert.equal(w.sh("diff", "--cached", "--name-only").stdout, "", "the API cannot override the secret guard");
    assert.equal((await call(srv, "POST", "/api/git/stage", { body: { paths: ["src/a.ts"] } })).json.ok, true);
    const needs = await call(srv, "POST", "/api/git/commit", { body: {} }); assert.equal(needs.json.status, "needs_message"); assert.ok(needs.json.suggestions.length >= 1);
    assert.equal((await call(srv, "POST", "/api/git/commit", { body: { message: "fix bug" } })).json.status, "blocked");
    const pend = await call(srv, "POST", "/api/git/commit", { body: { message: "feat(api): add a new module" } }); assert.equal(pend.json.status, "pending_approval"); assert.equal(w.sh("rev-parse", "HEAD").stdout, head, "nothing committed before the decision");
    const list = await call(srv, "GET", "/api/approvals?status=pending"); assert.equal(list.json.approvals.length, 1); assert.match(list.json.approvals[0].preview, /feat\(api\)/);
    const done = await call(srv, "POST", `/api/approvals/${pend.json.approvalId}`, { body: { decision: "approve" } }); assert.equal(done.json.approval.status, "approved"); assert.equal(done.json.result.ok, true); assert.notEqual(w.sh("rev-parse", "HEAD").stdout, head);
    assert.match((await call(srv, "POST", `/api/approvals/${pend.json.approvalId}`, { body: { decision: "approve" } })).json.error, /already approved/); assert.equal((await call(srv, "POST", "/api/approvals/ffffffff", { body: { decision: "approve" } })).status, 404);
    assert.equal((await call(srv, "POST", "/api/git/branch", { body: { name: "feature/api", mode: "create-switch" } })).json.ok, true);
    const push = await call(srv, "POST", "/api/git/push", { body: {} }); assert.equal(push.json.status, "pending_approval"); assert.equal(w.remoteRef("refs/heads/feature/api"), "");
    const den = await call(srv, "POST", `/api/approvals/${push.json.approvalId}`, { body: { decision: "deny" } }); assert.equal(den.json.approval.status, "denied"); assert.equal(w.remoteRef("refs/heads/feature/api"), "", "a denied push publishes nothing");
    const push2 = await call(srv, "POST", "/api/git/push", { body: { remote: "origin", branch: "feature/api" } }); const ok = await call(srv, "POST", `/api/approvals/${push2.json.approvalId}`, { body: { decision: "approve" } });
    assert.equal(ok.json.result.ok, true, JSON.stringify(ok.json)); assert.equal(w.remoteRef("refs/heads/feature/api"), w.sh("rev-parse", "HEAD").stdout.trim());
    assert.equal((await call(srv, "POST", "/api/git/push", { body: { remote: "https://evil.example/x.git" } })).json.status, "blocked");
    const cred = w.sh("remote", "add", "leaky", "https://u:SuperSecretPw99@example.invalid/x.git"); assert.ok(!(await call(srv, "GET", "/api/git/status")).text.includes("SuperSecretPw99"));
  } finally { await srv.close(); }
});
test("server: autonomous run end to end — progress is real, the patch needs approval, apply happens only after it", async () => {
  const w = world(); const srv = await startServer({ root: w.dir, provider: smart() });
  try {
    const before = w.sh("status", "--porcelain").stdout; const start = await call(srv, "POST", "/api/runs", { body: { request: "The cart total is wrong: total() ignores the quantity of each item" } }); assert.equal(start.status, 202);
    const id = start.json.runId; assert.match(id, /^run-/); assert.equal((await call(srv, "POST", "/api/runs", { body: { request: "another problem" } })).status, 409, "one run at a time per workspace");
    const pending = await until(async () => { const a = await call(srv, "GET", "/api/approvals?status=pending"); return a.json.approvals.find((x) => x.kind === "apply.patch"); });
    assert.match(pending.preview, /src\/cart\.js/); assert.equal(fs.readFileSync(path.join(w.dir, "src/cart.js"), "utf-8"), CART_BUG, "nothing applied while the approval is pending");
    const mid = (await call(srv, "GET", `/api/runs/${id}`)).json; assert.equal(mid.status, "verified"); assert.equal(mid.attempts.length, 2); assert.ok(mid.events.length > 10); assert.equal(mid.phase, "approval");
    // regression (found in a real browser): the history list must show the VERIFIED result while the apply approval is pending, not "running · starting"
    const listed = (await call(srv, "GET", "/api/runs")).json.runs.find((r) => r.runId === id); assert.equal(listed.status, "verified"); assert.equal(listed.phase, "approval");
    assert.match((await call(srv, "GET", `/api/runs/${id}/patch`)).text, /b\.qty/);
    const dec = await call(srv, "POST", `/api/approvals/${pending.id}`, { body: { decision: "approve" } }); assert.equal(dec.json.approval.status, "approved");
    const fin = await until(async () => { const r = (await call(srv, "GET", `/api/runs/${id}`)).json; return r.apply?.state === "applied" && r.finishedAt ? r : null; });
    assert.equal(fs.readFileSync(path.join(w.dir, "src/cart.js"), "utf-8"), CART_OK); assert.equal(fin.audit.chainValid, true);
    assert.match((await call(srv, "GET", `/api/runs/${id}/report`)).text, /# AETHER engineering report/); const au = (await call(srv, "GET", `/api/runs/${id}/audit`)).json; assert.equal(au.verification.ok, true); assert.ok(au.records.some((r) => r.kind === "approval.approved"));
    assert.ok((await call(srv, "GET", "/api/runs")).json.runs.some((r) => r.runId === id)); assert.equal((await call(srv, "GET", "/api/memory")).json.strategies.find((s) => s.name === "implement:ai-patch").successes, 1);
    for (const bad of ["../../etc/passwd", "run-x", "nope"]) assert.equal((await call(srv, "GET", `/api/runs/${encodeURIComponent(bad)}`)).status, 404);
    assert.equal((await call(srv, "GET", `/api/runs/${id}/nothing`)).status, 404);
  } finally { await srv.close(); }
});
test("server: a declined apply leaves the working tree untouched; context endpoint is read-only and secret-free", async () => {
  const w = world({ ...FIXTURE, ".env": "SECRET=abcdefghijkl\n" }); const srv = await startServer({ root: w.dir, provider: smart() });
  try {
    const { json: { runId } } = await call(srv, "POST", "/api/runs", { body: { request: "cart total ignores quantity" } });
    const p = await until(async () => (await call(srv, "GET", "/api/approvals?status=pending")).json.approvals.find((x) => x.kind === "apply.patch")); await call(srv, "POST", `/api/approvals/${p.id}`, { body: { decision: "deny" } });
    const fin = await until(async () => { const r = (await call(srv, "GET", `/api/runs/${runId}`)).json; return r.finishedAt ? r : null; }); assert.equal(fin.apply.state, "declined"); assert.equal(fs.readFileSync(path.join(w.dir, "src/cart.js"), "utf-8"), CART_BUG);
    const c = await call(srv, "GET", "/api/context?q=cart%20total%20quantity&limit=3"); assert.equal(c.status, 200); assert.ok(c.json.hits.length <= 3); assert.ok(!c.text.includes("abcdefghijkl"));
  } finally { await srv.close(); }
});

// ───────────────────────────── MCP ─────────────────────────────
function mcp(cwd, env = {}) {
  const p = spawn(process.execPath, [CLI, "mcp"], { cwd, env: { ...process.env, NEBIUS_API_KEY: "", AETHER_HOME: process.env.AETHER_HOME, ...env } }); let buf = ""; const waiters = new Map(); let id = 0;
  p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const j = JSON.parse(line); waiters.get(j.id)?.(j); waiters.delete(j.id); } });
  const rpc = (method, params) => new Promise((res) => { const n = ++id; waiters.set(n, res); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  const call = async (name, args = {}) => { const r = await rpc("tools/call", { name, arguments: args }); const text = r.result?.content?.[0]?.text ?? ""; let json = null; try { json = JSON.parse(text.split("\n\nNOT DONE")[0]); } catch { /* text */ } return { isError: r.result?.isError, text, json, error: r.error }; };
  return { rpc, call, raw: (s) => p.stdin.write(s), close: () => p.stdin.end() };
}
const ENGINE = ["aether_context", "aether_git_status", "aether_git_stage", "aether_git_unstage", "aether_git_branch", "aether_git_commit", "aether_git_push", "aether_run_start", "aether_run_status", "aether_runs", "aether_approvals", "aether_approve"];
test("MCP: schemas for all tools; autoApprove contains ONLY read-only tools (nothing that can write, commit, push, apply or approve)", async () => {
  const w = world(); const c = mcp(w.dir);
  try {
    assert.equal((await c.rpc("initialize", {})).result.serverInfo.name, "aether"); assert.match((await c.rpc("initialize", {})).result.instructions, /aether_approve only after they confirm/);
    const tools = (await c.rpc("tools/list")).result.tools; const names = tools.map((t) => t.name);
    for (const n of ["aether_coffin", "aether_resurrect", "aether_sweep", "aether_drift", "aether_exorcise", "aether_whisper", "aether_oath", ...ENGINE]) assert.ok(names.includes(n), n);
    for (const t of tools.filter((x) => ENGINE.includes(x.name))) { assert.equal(t.inputSchema.type, "object"); assert.equal(t.inputSchema.additionalProperties, false, t.name); assert.ok(t.description.length > 40); }
    const auto = JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".kiro", "settings", "mcp.json"), "utf-8")).mcpServers.aether.autoApprove;
    const MUTATING = ["aether_coffin", "aether_drift", "aether_exorcise", "aether_sweep", "aether_git_stage", "aether_git_unstage", "aether_git_branch", "aether_git_commit", "aether_git_push", "aether_run_start", "aether_approve"];
    for (const m of MUTATING) assert.ok(!auto.includes(m), `${m} must not be auto-approved`);
    for (const a of auto) assert.ok(names.includes(a), `autoApprove names a real tool: ${a}`);
    assert.ok(auto.includes("aether_git_status") && auto.includes("aether_approvals"));
  } finally { c.close(); }
});
test("MCP: input validation gives actionable errors; unknown tools and malformed requests are handled", async () => {
  const w = world(); const c = mcp(w.dir);
  try {
    for (const [name, args, re] of [["aether_git_commit", { message: 5 }, /"message" must be a string/], ["aether_git_commit", { bogus: 1 }, /unknown argument "bogus"/], ["aether_git_branch", { name: "x", mode: "delete" }, /one of: create, switch, create-switch/], ["aether_git_branch", {}, /"name" is required/], ["aether_git_stage", { paths: "src" }, /must be an array/], ["aether_git_stage", {}, /Pass paths/], ["aether_run_start", { request: "x" }, /must not be empty|>= /], ["aether_run_start", { request: "fix the bug", max_repairs: 9 }, /<= 5/], ["aether_run_start", { request: "fix the bug", edits: "x" }, /must be an object/], ["aether_approve", { id: "abcd1234", decision: "maybe" }, /one of: approve, deny/], ["aether_context", { limit: 0 }, />= 1/], ["aether_git_push", { remote: "a\0b" }, /NUL/]]) { const r = await c.call(name, args); assert.equal(r.isError, true, name + JSON.stringify(args)); assert.match(r.text, re, name); }
    assert.equal((await c.rpc("tools/call", { name: "nope", arguments: {} })).error.code, -32602); assert.equal((await c.rpc("tools/call", { name: "aether_runs", arguments: [] })).error.code, -32602); assert.equal((await c.rpc("nonsense")).error.code, -32601);
    c.raw("{broken\n"); c.raw("[]\n"); const after = await c.rpc("ping"); assert.deepEqual(after.result, {}, "the server survives malformed input");
    assert.equal((await c.call("aether_approve", { id: "deadbeef", decision: "approve", cwd: ".." })).isError, true);
    assert.match((await c.call("aether_git_status", { cwd: "/etc" })).text, /Refused/);
  } finally { c.close(); }
});
test("MCP: Git workflow — staging is direct, commit and push return pending_approval and act ONLY after aether_approve", async () => {
  const w = world(); const c = mcp(w.dir);
  try {
    write(w.dir, "src/a.ts"); write(w.dir, "id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----\nx\n-----END OPENSSH PRIVATE KEY-----\n"); const head = w.sh("rev-parse", "HEAD").stdout;
    const st = await c.call("aether_git_status"); assert.equal(st.json.branch, "main"); assert.equal(st.json.untracked.length, 2);
    const refused = await c.call("aether_git_stage", { all: true }); assert.equal(refused.isError, true); assert.match(refused.text, /secret-class/); assert.equal(w.sh("diff", "--cached", "--name-only").stdout, "");
    assert.equal((await c.call("aether_git_stage", { paths: ["src/a.ts"] })).json.ok, true);
    const sug = await c.call("aether_git_commit", {}); assert.ok(sug.json.suggestions.length >= 1);
    assert.equal((await c.call("aether_git_commit", { message: "fix bug" })).json.status, "blocked");
    const pend = await c.call("aether_git_commit", { message: "feat(mcp): add the new module" }); assert.equal(pend.json.status, "pending_approval"); assert.match(pend.text, /NOT DONE YET: show the preview/); assert.equal(w.sh("rev-parse", "HEAD").stdout, head);
    assert.equal((await c.call("aether_approvals")).json.pending.length, 1);
    const go = await c.call("aether_approve", { id: pend.json.approvalId, decision: "approve" }); assert.equal(go.json.result.ok, true); assert.notEqual(w.sh("rev-parse", "HEAD").stdout, head);
    assert.equal((await c.call("aether_git_branch", { name: "feature/mcp", mode: "create-switch" })).json.ok, true);
    const push = await c.call("aether_git_push", {}); assert.equal(push.json.status, "pending_approval"); assert.equal(w.remoteRef("refs/heads/feature/mcp"), "");
    await c.call("aether_approve", { id: push.json.approvalId, decision: "deny" }); assert.equal(w.remoteRef("refs/heads/feature/mcp"), "");
    const push2 = await c.call("aether_git_push", { remote: "origin" }); await c.call("aether_approve", { id: push2.json.approvalId, decision: "approve" }); assert.equal(w.remoteRef("refs/heads/feature/mcp"), w.sh("rev-parse", "HEAD").stdout.trim());
    for (const bad of [{ remote: "https://evil.example/x.git" }, { remote: "/tmp/x" }, { branch: "main:other" }, { branch: "+main" }]) assert.equal((await c.call("aether_git_push", bad)).json.status, "blocked", JSON.stringify(bad));
    assert.match((await c.call("aether_approve", { id: push.json.approvalId, decision: "approve" })).json.error, /already denied/);
  } finally { c.close(); }
});
test("MCP: autonomous run with a supplied patch works offline; apply needs aether_approve; a second concurrent run is refused", async () => {
  const w = world(); const c = mcp(w.dir);
  try {
    const start = await c.call("aether_run_start", { request: "The cart total is wrong: total() ignores quantity", edits: { edits: [{ path: "src/cart.js", action: "write", content: CART_OK }] } }); assert.ok(start.json.runId, start.text);
    assert.equal((await c.call("aether_run_start", { request: "something else entirely" })).isError, true);
    const st = await until(async () => { const r = await c.call("aether_run_status", { run_id: start.json.runId }); return r.json?.apply?.state === "pending" ? r : null; });
    assert.equal(st.json.status, "verified"); assert.equal(st.json.attempts[0].tests, true); assert.deepEqual(st.json.filesChanged, [{ path: "src/cart.js", status: "M" }]); assert.match(st.json.next, /aether_approve/); assert.equal(fs.readFileSync(path.join(w.dir, "src/cart.js"), "utf-8"), CART_BUG);
    const ap = st.json.pendingApprovals.find((x) => x.kind === "apply.patch"); assert.ok(ap);
    await c.call("aether_approve", { id: ap.id, decision: "approve" }); await until(async () => (await c.call("aether_run_status", { run_id: start.json.runId })).json.apply.state === "applied");
    assert.equal(fs.readFileSync(path.join(w.dir, "src/cart.js"), "utf-8"), CART_OK); assert.equal((await c.call("aether_runs")).json.runs[0].runId, start.json.runId);
    assert.equal((await c.call("aether_run_status", { run_id: "run-zzzz" })).json.error, "Unknown run_id.");
    const ctx = await c.call("aether_context", { query: "cart total quantity", limit: 3 }); assert.ok(ctx.json.hits.length >= 1);
  } finally { c.close(); }
});
test("MCP: legacy tools are unchanged (validation-only oath, refusal outside the workspace) and a message named like a subcommand is just a message", async () => {
  const w = world(); const c = mcp(w.dir);
  try {
    for (const m of ["push", "ship", "commit"]) { const r = await c.call("aether_oath", { message: m }); assert.match(r.text, /not an acceptable sacrifice/, m); }
    assert.equal(w.sh("rev-parse", "HEAD").stdout, w.sh("rev-parse", "origin/main").stdout);
    assert.match((await c.call("aether_whisper", { error: "Cannot find module 'x'" })).text, /module/i);
  } finally { c.close(); }
});
