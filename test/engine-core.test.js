// P1/P2: policy, audit, approval, context, provider failure handling, sandbox. Temp repos only.
const test = require("node:test");
const { grantSync, grantExec, sha256 } = require("./helpers/approvals.js");
process.env.AETHER_PREAUTH ??= "test,build"; // these suites run fixture repositories the tests wrote themselves
const assert = require("node:assert/strict");
const fc = require("fast-check");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const policy = require("../dist/engine/policy.js");
const { AuditLog } = require("../dist/engine/audit.js");
const { ApprovalGateway } = require("../dist/engine/approval.js");
const secrets = require("../dist/engine/secrets.js");
const { ProjectContext } = require("../dist/engine/context.js");
const { Sandbox, fingerprint, applyPatchToTree } = require("../dist/engine/sandbox.js");
const { tryComplete, NoProvider, ScriptedProvider } = require("../dist/engine/provider.js");

const tmp = (p = "aether-eng-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
function repo(files = {}) {
  const dir = tmp();
  const sh = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf-8" });
  sh("init", "-q"); sh("config", "user.email", "t@t.t"); sh("config", "user.name", "t");
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  sh("add", "-A"); sh("commit", "-qm", "chore: seed", "--allow-empty");
  return { dir, sh };
}

// ── policy ──────────────────────────────────────────────────────────────────
test("policy: read-only git is auto; unknown git is denied by default", () => {
  for (const a of [["status"], ["diff", "--cached", "--stat"], ["log", "-n", "5"], ["rev-parse", "HEAD"], ["branch"], ["remote", "-v"], ["config", "--get", "user.name"]]) assert.equal(policy.classifyGit(a).class, "auto", a.join(" "));
  for (const a of [["gc"], ["filter-branch"], ["update-ref", "x", "y"], ["merge", "x"], ["pull"], ["rebase"], ["stash"], ["tag", "-d", "x"], ["cherry-pick", "x"]]) assert.equal(policy.classifyGit(a).class, "deny", a.join(" "));
});
test("policy: destructive and force operations are DENIED, whatever the spelling", () => {
  const denied = [
    ["push", "--force", "origin", "main"], ["push", "-f", "origin", "main"], ["push", "--force-with-lease", "origin", "main"], ["push", "origin", "+main"], ["push", "-fu", "origin", "main"],
    ["push", "--mirror", "origin"], ["push", "--delete", "origin", "x"], ["push", "origin", ":x"], ["push", "origin", "a:b"], ["push", "origin", "--no-verify"], ["push", "--receive-pack=evil", "origin"],
    ["push", "https://evil.example/x.git", "main"], ["push", "/tmp/steal.git", "main"], ["push", "--all", "origin"], ["push", "--tags", "origin"],
    ["reset", "--hard"], ["reset", "HEAD~1"], ["clean", "-fd"], ["clean", "-fdx"], ["checkout", "--", "."], ["checkout", "-f", "x"], ["restore", "."], ["restore", "--worktree", "x"],
    ["add", "-A"], ["add", "--all"], ["add", "-f", "--", ".env"], ["add", "."], ["switch", "-f", "x"], ["switch", "--discard-changes", "x"], ["switch", "-C", "x"],
    ["branch", "-D", "x"], ["branch", "-d", "x"], ["branch", "-m", "a", "b"], ["branch", "--force", "x"], ["remote", "add", "x", "y"], ["remote", "set-url", "o", "u"], ["config", "user.name", "x"],
    ["commit", "--amend"], ["commit", "-a", "-m", "x"], ["commit", "--allow-empty", "-m", "x"], ["-c", "core.sshCommand=evil", "status"], ["diff", "--output=/tmp/x"], ["log", "--ext-diff"],
  ];
  for (const a of denied) assert.equal(policy.classifyGit(a).class, "deny", a.join(" "));
});
test("policy: commit and push are approve-class; fetch needs a remote NAME", () => {
  assert.equal(policy.classifyGit(["commit", "-F", "-"]).class, "approve");
  assert.equal(policy.classifyGit(["push", "origin", "feature/x"]).class, "approve");
  assert.equal(policy.classifyGit(["push", "-u", "origin", "feature/x"]).class, "approve");
  assert.equal(policy.classifyGit(["fetch", "origin"]).class, "approve");
  assert.equal(policy.classifyGit(["fetch", "https://x/y"]).class, "deny");
});
test("PBT policy: any push whose argv contains a force/delete/mirror token is denied", () => {
  const bad = fc.constantFrom("--force", "-f", "--force-with-lease", "--force-with-lease=main", "--mirror", "--delete", "-d", "--prune", "-fu", "+main", ":main", "origin:main");
  fc.assert(fc.property(fc.array(fc.constantFrom("origin", "main", "-u", "feature/x"), { maxLength: 3 }), bad, fc.nat(4), (rest, b, at) => {
    const args = [...rest]; args.splice(Math.min(at, args.length), 0, b);
    return policy.classifyGit(["push", ...args]).class === "deny";
  }), { numRuns: 300 });
});
test("PBT policy: classifyGit is total — never throws, always a valid class", () => {
  fc.assert(fc.property(fc.array(fc.string(), { maxLength: 6 }), (a) => ["auto", "approve", "deny"].includes(policy.classifyGit(a).class)), { numRuns: 300 });
});
test("policy: sandbox commands — tests auto, shells and network tools denied, unknown needs approval", () => {
  for (const a of [["npm", "test"], ["npm", "run", "build"], ["node", "--test", "test/a.test.js"], ["pytest"], ["go", "test", "./..."], ["cargo", "test"]]) assert.equal(policy.classifyCommand(a).class, "auto", a.join(" "));
  for (const a of [["sh", "-c", "x"], ["bash"], ["curl", "http://x"], ["wget", "x"], ["rm", "-rf", "x"], ["sudo", "x"], ["ssh", "h"], ["node", "-e", "1"], ["node", "--require", "x", "--test"], ["/bin/ls"], ["npm", "--prefix", "/", "test"], ["env"]]) assert.equal(policy.classifyCommand(a).class, "deny", a.join(" "));
  for (const a of [["npm", "install"], ["npm", "ci"], ["npx", "cowsay"], ["node", "script.js"], ["make"]]) assert.equal(policy.classifyCommand(a).class, "approve", a.join(" "));
  assert.equal(policy.classifyCommand(["git", "push", "--force"]).class, "deny");
});

// ── secrets ─────────────────────────────────────────────────────────────────
test("secrets: secret-class paths are recognised, examples are not", () => {
  for (const p of [".env", "app/.env.local", "id_rsa", "certs/server.pem", "a/.npmrc", "secrets.json", "terraform.tfstate", ".aws/credentials", "service-account-prod.json"]) assert.ok(secrets.isSecretPath(p), p);
  for (const p of [".env.example", "src/env.ts", "README.md", "id_rsa.pub", "src/secrets-manager.ts"]) assert.ok(!secrets.isSecretPath(p), p);
});
test("secrets: URL credentials are stripped for display", () => {
  assert.equal(secrets.stripUrlCredentials("https://alice:tok3n@github.com/o/r.git"), "https://github.com/o/r.git");
  assert.equal(secrets.stripUrlCredentials("https://tok3n@github.com/o/r.git"), "https://github.com/o/r.git");
  assert.equal(secrets.stripUrlCredentials("git@github.com:o/r.git"), "git@github.com:o/r.git");
  assert.equal(secrets.stripUrlCredentials("/tmp/bare.git"), "/tmp/bare.git");
});

// ── audit ───────────────────────────────────────────────────────────────────
test("audit: hash chain verifies, redacts secrets, and detects edits, truncation and reordering", () => {
  const f = path.join(tmp(), "a.jsonl");
  const log = new AuditLog(f, "r1");
  log.append("one", { token: "ghp_" + "a".repeat(30), nested: { s: "STRIPE_SECRET=sk_live_abcdefghijklmnop" } });
  log.append("two", { ok: 1 }); log.append("three", { ok: 2 });
  assert.deepEqual(AuditLog.verify(f), { ok: true, count: 3 });
  assert.ok(!fs.readFileSync(f, "utf-8").includes("ghp_aaaa"));
  assert.ok(!fs.readFileSync(f, "utf-8").includes("sk_live_abcdefghijklmnop"));
  const lines = fs.readFileSync(f, "utf-8").trim().split("\n");
  fs.writeFileSync(f, lines.join("\n").replace('"ok":1', '"ok":9') + "\n"); assert.equal(AuditLog.verify(f).ok, false);
  fs.writeFileSync(f, [lines[0], lines[2]].join("\n") + "\n"); assert.equal(AuditLog.verify(f).ok, false);
  fs.writeFileSync(f, lines.slice(0, 2).join("\n") + "\n"); assert.equal(AuditLog.verify(f).ok, true, "a clean prefix is still a valid chain");
  fs.writeFileSync(f, lines.join("\n") + "\nnot json\n"); assert.equal(AuditLog.verify(f).ok, false);
  const again = new AuditLog(f.replace("a.", "b."), "r2"); again.append("x", {}); const resumed = new AuditLog(f.replace("a.", "b."), "r2"); resumed.append("y", {});
  assert.equal(AuditLog.verify(f.replace("a.", "b.")).count, 2, "a new instance continues the chain");
});

// ── approval ────────────────────────────────────────────────────────────────
const req = (over = {}) => ({ kind: "git.push", summary: "push", class: "approve", risk: "medium", reasons: ["r"], target: "origin/main", binding: "b", preview: "p", ...over });
test("approval: deny-class can never be approved — by decider, by --yes, or by resolve()", async () => {
  const g = new ApprovalGateway({ decider: () => true, yes: true });
  assert.equal((await g.request(req({ class: "deny" }))).status, "denied");
  const g2 = new ApprovalGateway({});
  const d = await g2.defer(req({ class: "deny" }), async () => "ran"); assert.equal(d.status, "denied");
  const r = await g2.resolve(d.id, true, "attacker"); assert.equal(r.result, undefined);
});
test("approval: decider, --yes, deferred resolve, deny, and expiry", async () => {
  assert.equal((await new ApprovalGateway({ decider: () => false }).request(req())).status, "denied");
  assert.equal((await new ApprovalGateway({ decider: async () => true }).request(req())).status, "approved");
  assert.equal((await new ApprovalGateway({ yes: true }).request(req())).decidedBy, "flag:--yes");
  assert.equal((await new ApprovalGateway({}).request(req())).status, "pending", "no decider, no flag: stays pending");
  const g = new ApprovalGateway({}); let ran = 0;
  const p = await g.defer(req(), async () => { ran++; return "done"; });
  assert.equal(ran, 0, "nothing runs before a decision");
  assert.equal((await g.resolve(p.id, true, "human")).result, "done"); assert.equal(ran, 1);
  assert.match((await g.resolve(p.id, true, "human")).error, /already/);
  const q = await g.defer(req(), async () => { ran++; }); await g.resolve(q.id, false, "human"); assert.equal(ran, 1, "denied work never runs");
  const w = new ApprovalGateway({ waitMs: 30 }); assert.equal((await w.request(req())).status, "expired");
  await assert.rejects(() => g.resolve("nope", true, "x"), /Unknown approval/);
});

// ── provider failures ───────────────────────────────────────────────────────
test("provider: failures and absence degrade gracefully, errors are redacted", async () => {
  assert.deepEqual(await tryComplete(new NoProvider(), "s", "u"), { text: null, usedAI: false });
  const boom = new ScriptedProvider(() => { throw new Error("401 key ghp_" + "b".repeat(30)); });
  const r = await tryComplete(boom, "s", "u"); assert.equal(r.text, null); assert.ok(r.error && !r.error.includes("ghp_bbbb"));
});

// ── context ─────────────────────────────────────────────────────────────────
const FIX = {
  "package.json": JSON.stringify({ name: "x", scripts: { test: "node --test test/", build: "echo ok" }, dependencies: { left: "1.0.0" } }),
  "src/cart.ts": "import { price } from './price';\nexport function total(items: number[]) { return items.reduce((a, b) => a + price(b), 0); }\n",
  "src/price.ts": "export const price = (n: number) => n * 2;\nexport function discount(n: number) { return n; }\n",
  "src/unrelated.ts": "export class Logger { log() {} }\n",
  "test/cart.test.js": "require('node:test');\n",
  ".env": "STRIPE_SECRET=sk_live_abcdefghijklmnop\n", "secrets.json": '{"k":"v"}',
  "src/leak.ts": "const T = 'ghp_" + "c".repeat(30) + "';\nexport function leaky() { return T; }\n",
  "pkg/__init__.py": "", "pkg/a.py": "from .b import helper\n", "pkg/b.py": "def helper():\n    return 1\n",
};
test("context: structure, import graph, symbols, test commands and git summary", () => {
  const { dir } = repo(FIX); const c = ProjectContext.build(dir);
  assert.deepEqual(c.imports["src/cart.ts"], ["src/price.ts"]);
  assert.deepEqual(c.dependents["src/price.ts"], ["src/cart.ts"]);
  assert.deepEqual(c.imports["pkg/a.py"], ["pkg/b.py"]);
  assert.ok(c.symbols.some((s) => s.name === "total" && s.file === "src/cart.ts" && s.line === 2));
  assert.ok(c.symbols.some((s) => s.name === "price" && s.kind === "function"));
  assert.ok(c.symbols.some((s) => s.name === "Logger" && s.kind === "class"));
  assert.ok(c.symbols.some((s) => s.name === "helper" && s.file === "pkg/b.py"));
  assert.deepEqual(c.summary.testCommands, [["npm", "run", "build"], ["npm", "test"]]);
  assert.equal(c.summary.git.isRepo, true); assert.equal(c.summary.git.recent[0].subject, "chore: seed");
  assert.deepEqual(c.summary.dependencies, ["left"]);
});
test("context: retrieval ranks relevant files first and explains why", () => {
  const { dir } = repo(FIX); const c = ProjectContext.build(dir);
  const hits = c.retrieve("the cart total is wrong when price changes");
  assert.equal(hits[0].rel, "src/cart.ts"); assert.ok(hits.some((h) => h.rel === "src/price.ts"));
  assert.ok(hits[0].reasons.length > 0); assert.ok(hits[0].snippet.length > 0);
  assert.equal(c.retrieve("look at src/unrelated.ts")[0].rel, "src/unrelated.ts");
  assert.deepEqual(c.retrieve("zzzqqq nothing"), []);
  assert.deepEqual(c.retrieve(""), []);
});
test("context: secret files never enter the context, and model text is redacted", () => {
  const { dir } = repo(FIX); const c = ProjectContext.build(dir);
  assert.ok(!c.files.some((f) => f.rel === ".env" || f.rel === "secrets.json"));
  const text = c.renderForModel(c.retrieve("leaky token"), 20000);
  assert.ok(!text.includes("sk_live_abcdefghijklmnop") && !text.includes("ghp_cccc"));
  assert.match(text, /REDACTED/);
});
test("context: works on a non-git folder and an empty folder", () => {
  const d = tmp(); fs.writeFileSync(path.join(d, "a.js"), "export function f(){}\n");
  assert.equal(ProjectContext.build(d).summary.git.isRepo, false);
  assert.equal(ProjectContext.build(tmp()).summary.fileCount, 0);
});

// ── sandbox ─────────────────────────────────────────────────────────────────
test("sandbox: edits happen in a worktree; the original tree is byte-identical; the result is a patch", async () => {
  const { dir } = repo({ "a.txt": "one\n" }); fs.writeFileSync(path.join(dir, "dirty.txt"), "uncommitted\n");
  const before = fingerprint(dir);
  const sb = Sandbox.create(dir, { runId: "t1" });
  assert.ok(!sb.root.startsWith(dir), "worktree is outside the developer's tree");
  sb.writeFile("a.txt", "two\n"); sb.writeFile("new/dir/b.txt", "b\n");
  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf-8"), "one\n");
  assert.equal(fingerprint(dir), before);
  assert.deepEqual(sb.changedFiles().map((f) => f.path).sort(), ["a.txt", "new/dir/b.txt"]);
  assert.match(sb.patch(), /\+two/);
  sb.destroy();
  assert.ok(!fs.existsSync(sb.root)); assert.equal(fingerprint(dir), before);
  assert.ok(!spawnSync("git", ["worktree", "list"], { cwd: dir, encoding: "utf-8" }).stdout.includes("aether-wt"));
});
test("sandbox: path traversal, absolute paths, NUL, .git, symlinks and secret files are all refused", () => {
  const { dir } = repo({ "a.txt": "x\n" }); const outside = tmp(); fs.writeFileSync(path.join(outside, "target.txt"), "outside\n");
  const sb = Sandbox.create(dir, { runId: "t2" });
  try {
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "..", ".", "", "a\0b", "C:\\x", ".git/config", ".GIT/hooks/pre-commit"]) assert.throws(() => sb.writeFile(bad, "x"), /./, JSON.stringify(bad));
    for (const bad of ["../x", "/etc/passwd", ".git/HEAD"]) assert.throws(() => sb.readFile(bad), /./, bad);
    for (const sec of [".env", "a/.env.local", "id_rsa", "x.pem"]) { assert.throws(() => sb.writeFile(sec, "x"), /secret-class/, sec); }
    fs.symlinkSync(path.join(outside, "target.txt"), path.join(sb.root, "link.txt"));
    assert.throws(() => sb.readFile("link.txt"), /outside the workspace/); assert.throws(() => sb.writeFile("link.txt", "pwn"), /symlink/);
    fs.symlinkSync(outside, path.join(sb.root, "linkdir"));
    assert.throws(() => sb.writeFile("linkdir/new.txt", "pwn"), /outside the workspace/);
    fs.symlinkSync(path.join(outside, "dangling"), path.join(sb.root, "dangle")); assert.throws(() => sb.writeFile("dangle", "pwn"), /symlink/);
    assert.equal(fs.readFileSync(path.join(outside, "target.txt"), "utf-8"), "outside\n"); assert.ok(!fs.existsSync(path.join(outside, "new.txt")) && !fs.existsSync(path.join(outside, "dangling")));
    assert.throws(() => sb.writeFile("big.txt", "x".repeat(1_000_001)), /1 MB/);
    assert.deepEqual(sb.list(".").filter((n) => n === ".git" || n === ".git/"), []);
  } finally { sb.destroy(); }
});
test("PBT sandbox: no generated relative path can resolve outside the worktree", () => {
  const { dir } = repo({ "a.txt": "x\n" }); const sb = Sandbox.create(dir, { runId: "t3" });
  try {
    fc.assert(fc.property(fc.array(fc.constantFrom("..", ".", "a", "b", "..\\", "%2e%2e", "~", "\0"), { minLength: 1, maxLength: 6 }).map((p) => p.join("/")), (rel) => {
      try { const r = sb.resolve(rel); return r === sb.root || r.startsWith(sb.root + path.sep); } catch { return true; }
    }), { numRuns: 400 });
  } finally { sb.destroy(); }
});
test("sandbox: commands — allowlist, approval, scrubbed environment, timeout and output cap", async () => {
  const { dir } = repo({ "package.json": JSON.stringify({ scripts: { test: "node -e \"console.log('tests ran')\"" } }), "env.js": "console.log(JSON.stringify(Object.keys(process.env)));", "spin.js": "setInterval(()=>{},1000)", "loud.js": "console.log('x'.repeat(2000000))" });
  process.env.NEBIUS_API_KEY = "nebius-test-key-123456"; process.env.GITHUB_TOKEN = "ghp_" + "z".repeat(30);
  const sb = Sandbox.create(dir, { runId: "t4" });
  try {
    await assert.rejects(() => sb.exec(["sh", "-c", "echo hi"]), /refused/); await assert.rejects(() => sb.exec(["curl", "http://127.0.0.1"]), /refused/);
    await assert.rejects(() => sb.exec(["node", "env.js"]), /needs approval/); await assert.rejects(() => sb.exec(["node", "--test", "../x"]), /outside/);
    const t = await sb.exec(["npm", "test"]); assert.equal(t.code, 0); assert.match(t.stdout, /tests ran/);
    const e = await sb.exec(["node", "env.js"], { approved: grantExec(["node", "env.js"]) }); const keys = JSON.parse(e.stdout.trim());
    assert.ok(!keys.includes("NEBIUS_API_KEY") && !keys.includes("GITHUB_TOKEN"), keys.join()); assert.ok(keys.includes("PATH"));
    const t0 = Date.now(); const s = await sb.exec(["node", "spin.js"], { approved: grantExec(["node", "spin.js"]), timeoutMs: 400 });
    assert.equal(s.timedOut, true); assert.ok(Date.now() - t0 < 5000);
    const l = await sb.exec(["node", "loud.js"], { approved: grantExec(["node", "loud.js"]), maxOutput: 10_000 }); assert.equal(l.truncated, true); assert.ok(l.stdout.length <= 10_000);
    assert.equal(sb.isolation().osBoundary, false); assert.equal(sb.isolation().level, "workspace");
  } finally { sb.destroy(); delete process.env.NEBIUS_API_KEY; delete process.env.GITHUB_TOKEN; }
});
test("sandbox: includeWorkingChanges copies tracked + non-secret untracked work INTO the worktree only", () => {
  const { dir } = repo({ "a.txt": "one\n" });
  fs.writeFileSync(path.join(dir, "a.txt"), "edited\n"); fs.writeFileSync(path.join(dir, "new.ts"), "n\n"); fs.writeFileSync(path.join(dir, ".env"), "SECRET=abcdefghij\n");
  const before = fingerprint(dir); const sb = Sandbox.create(dir, { runId: "t5", includeWorkingChanges: true });
  try { assert.equal(sb.readFile("a.txt"), "edited\n"); assert.equal(sb.readFile("new.ts"), "n\n"); assert.ok(!fs.existsSync(path.join(sb.root, ".env"))); assert.equal(fingerprint(dir), before); } finally { sb.destroy(); }
});
test("sandbox: not-a-repo and no-commit repositories fail with a clear error", () => {
  assert.throws(() => Sandbox.create(tmp(), { runId: "x" }), /not a git repository/);
  const d = tmp(); spawnSync("git", ["init", "-q"], { cwd: d }); assert.throws(() => Sandbox.create(d, { runId: "x" }), /no commits/);
});
test("applyPatchToTree: applies cleanly, refuses overlap with uncommitted work, refuses stale patches", () => {
  const { dir } = repo({ "a.txt": "one\n", "b.txt": "b\n" }); const sb = Sandbox.create(dir, { runId: "t6" });
  sb.writeFile("a.txt", "two\n"); const patch = sb.patch(); sb.destroy();
  fs.writeFileSync(path.join(dir, "a.txt"), "mine\n");
  const refused = applyPatchToTree(dir, patch, { approval: grantSync("apply.patch", sha256(patch)) }); assert.equal(refused.ok, false); assert.match(refused.error, /uncommitted changes in a\.txt/); assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf-8"), "mine\n");
  spawnSync("git", ["checkout", "--", "a.txt"], { cwd: dir });
  const ok = applyPatchToTree(dir, patch, { approval: grantSync("apply.patch", sha256(patch)) }); assert.equal(ok.ok, true); assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf-8"), "two\n");
  assert.equal(applyPatchToTree(dir, "", { approval: grantSync("apply.patch", sha256("")) }).ok, false);
});
