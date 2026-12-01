// P4: OATH Git workflow assistant. Temp repos and LOCAL BARE REMOTES only: nothing here can touch a real repo or remote.
const test = require("node:test");
const { grantSync } = require("./helpers/approvals.js");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { openRepo } = require("../dist/engine/git/repo.js");
const { getStatus } = require("../dist/engine/git/status.js");
const S = require("../dist/engine/git/stage.js");
const B = require("../dist/engine/git/branch.js");
const C = require("../dist/engine/git/commit.js");
const P = require("../dist/engine/git/push.js");
const { ship } = require("../dist/engine/git/ship.js");
const { guided } = require("../dist/engine/git/guided.js");
const { ScriptedPrompter } = require("../dist/engine/git/prompter.js");
const { ApprovalGateway } = require("../dist/engine/approval.js");
const { PolicyDenied } = require("../dist/engine/git/exec.js");
const { AuditLog } = require("../dist/engine/audit.js");
const { ScriptedProvider, NoProvider } = require("../dist/engine/provider.js");
const { fingerprint } = require("../dist/engine/sandbox.js");

const CLI = path.join(__dirname, "..", "dist", "index.js");
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aether-oath-"));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
const write = (dir, f, c = "x\n") => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
function ident(dir) { git(dir, "config", "user.email", "t@t.t"); git(dir, "config", "user.name", "t"); }

/** A working repo on `main` wired to a local bare remote `origin` (already pushed once). */
function world(files = { "README.md": "# hi\n" }) {
  const base = tmp(); const bare = path.join(base, "remote.git"); git(base, "init", "-q", "--bare", "-b", "main", bare);
  const dir = path.join(base, "work"); fs.mkdirSync(dir); git(dir, "init", "-q", "-b", "main"); ident(dir);
  for (const [f, c] of Object.entries(files)) write(dir, f, c);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: initial commit for the tests");
  git(dir, "remote", "add", "origin", bare); git(dir, "push", "-q", "-u", "origin", "main");
  return { base, bare, dir, sh: (...a) => git(dir, ...a), remoteRef: (ref) => git(bare, "rev-parse", "--verify", "-q", ref).stdout.trim() };
}
function other(bare) { const d = path.join(tmp(), "other"); git(path.dirname(d), "clone", "-q", bare, d); ident(d); return d; }
function oath(dir, args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, "oath", ...args], { cwd: dir, encoding: "utf-8", input: "", env: { ...process.env, NEBIUS_API_KEY: "", GIT_TERMINAL_PROMPT: "0", ...env } });
  return { code: r.status, out: strip(r.stdout + r.stderr) };
}
const gw = (repo, o = {}) => new ApprovalGateway({ audit: repo.audit, ...o });

// ───────────────────────────── STATUS ─────────────────────────────
test("status: staged, unstaged, untracked, deleted, remotes, upstream, ahead and behind", () => {
  const w = world({ "a.ts": "a\n", "b.ts": "b\n", "c.ts": "c\n" });
  write(w.dir, "a.ts", "a2\n"); w.sh("add", "a.ts"); write(w.dir, "b.ts", "b2\n"); fs.unlinkSync(path.join(w.dir, "c.ts")); write(w.dir, "new.ts");
  w.sh("commit", "-qm", "feat: stage a only for the status test", "--", "a.ts"); // ahead 1
  const o = other(w.bare); write(o, "z.ts"); git(o, "add", "-A"); git(o, "commit", "-qm", "feat: remote side change for status"); git(o, "push", "-q"); w.sh("fetch", "-q"); // behind 1
  write(w.dir, "d.ts", "d\n"); w.sh("add", "d.ts");
  const s = getStatus(openRepo(w.dir));
  assert.equal(s.branch, "main"); assert.equal(s.upstream, "origin/main"); assert.equal(s.upstreamRemote, "origin");
  assert.equal(s.ahead, 1); assert.equal(s.behind, 1);
  assert.deepEqual(s.staged.map((e) => e.path), ["d.ts"]); assert.deepEqual(s.unstaged.map((e) => e.path).sort(), ["b.ts", "c.ts"]);
  assert.deepEqual(s.untracked, ["new.ts"]); assert.deepEqual(s.deleted, ["c.ts"]);
  assert.equal(s.remotes.length, 1); assert.equal(s.remotes[0].name, "origin"); assert.equal(s.clean, false); assert.equal(s.hasUncommitted, true);
});
test("status: unborn repo, detached HEAD and merge conflicts are detected", () => {
  const d = tmp(); git(d, "init", "-q", "-b", "main"); ident(d);
  let s = getStatus(openRepo(d)); assert.equal(s.unborn, true); assert.equal(s.branch, "main"); assert.equal(s.head, null); assert.equal(s.clean, true);
  const w = world({ "f.txt": "base\n" });
  w.sh("switch", "-qc", "side"); write(w.dir, "f.txt", "side\n"); w.sh("commit", "-qam", "feat: side change for conflict test");
  w.sh("switch", "-q", "main"); write(w.dir, "f.txt", "main\n"); w.sh("commit", "-qam", "feat: main change for conflict test");
  w.sh("merge", "side"); s = getStatus(openRepo(w.dir));
  assert.deepEqual(s.conflicts, ["f.txt"]); assert.equal(s.inProgress, "merge"); assert.deepEqual(s.staged, []);
  w.sh("merge", "--abort"); w.sh("checkout", "-q", "--detach", "HEAD"); s = getStatus(openRepo(w.dir)); assert.equal(s.detached, true); assert.equal(s.branch, null);
});
test("status: remote URL credentials are never exposed (status object, CLI output, audit log)", () => {
  const w = world(); const secret = "ghp_" + "q".repeat(30);
  w.sh("remote", "add", "leaky", `https://alice:${secret}@example.invalid/o/r.git`);
  const s = getStatus(openRepo(w.dir)); const leaky = s.remotes.find((r) => r.name === "leaky");
  assert.ok(leaky.hasCredentialsInUrl && !leaky.url.includes(secret) && !leaky.url.includes("alice:"));
  const r = oath(w.dir, ["status"]); assert.ok(!r.out.includes(secret));
  const j = oath(w.dir, ["status", "--json"]); assert.ok(!j.out.includes(secret)); assert.equal(JSON.parse(j.out).branch, "main");
  const audit = fs.readdirSync(path.join(w.dir, ".aether", "audit")).map((f) => fs.readFileSync(path.join(w.dir, ".aether", "audit", f), "utf-8")).join("");
  assert.ok(!audit.includes(secret), "audit log must not contain credentials");
});
test("status: outside a repository fails cleanly", () => { const r = oath(tmp(), ["status"]); assert.equal(r.code, 1); assert.match(r.out, /Not inside a git repository/); });

// ───────────────────────────── ADD / UNSTAGE ─────────────────────────────
test("add: all, a file, a directory, several paths, relative to the current directory", () => {
  const w = world(); write(w.dir, "src/a.ts"); write(w.dir, "src/deep/b.ts"); write(w.dir, "docs/c.md"); write(w.dir, "top.ts");
  const repo = openRepo(w.dir);
  assert.deepEqual(S.planAdd(repo, ["src/"]).files.map((f) => f.path), ["src/a.ts", "src/deep/b.ts"]);
  assert.deepEqual(S.planAdd(repo, ["top.ts", "docs/c.md"]).files.map((f) => f.path), ["docs/c.md", "top.ts"]);
  assert.equal(S.planAdd(repo, "all").files.length, 4);
  const sub = openRepo(path.join(w.dir, "src")); assert.equal(sub.root, repo.root); assert.deepEqual(S.planAdd(sub, ["."]).files.map((f) => f.path), ["src/a.ts", "src/deep/b.ts"]);
  assert.deepEqual(S.planAdd(sub, ["deep"]).files.map((f) => f.path), ["src/deep/b.ts"]);
  const r = S.executeAdd(repo, S.planAdd(repo, ["src/"])); assert.ok(r.ok); assert.deepEqual(getStatus(repo).staged.map((e) => e.path), ["src/a.ts", "src/deep/b.ts"]);
});
test("add: awkward file names are staged exactly (spaces, unicode, quotes, leading dash, newline)", { skip: process.platform === "win32" ? "NTFS cannot represent \" or newline in file names" : false }, () => {
  const w = world(); const names = ["sp ace.ts", "caf\u00e9.ts", 'quo"te.ts', "-dash.ts", "new\nline.ts", "日本語.md", ":(top)magic.ts"]; names.forEach((n) => write(w.dir, n));
  const repo = openRepo(w.dir); const r = S.executeAdd(repo, S.planAdd(repo, "all")); assert.ok(r.ok, r.error);
  assert.deepEqual(getStatus(repo).staged.map((e) => e.path).sort(), [...names].sort());
});
test("add: secret-class files are REFUSED without informed approval, allowed only by exact path", () => {
  const w = world(); write(w.dir, ".env", "PORT=3\n"); write(w.dir, "deploy/id_rsa", "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n"); write(w.dir, "certs/server.pem", "x"); write(w.dir, "src/conf.ts", "export const k = 'STRIPE_SECRET=sk_live_abcdefghijklmnop';\n"); write(w.dir, ".env.example", "PORT=\n"); write(w.dir, "ok.ts");
  const repo = openRepo(w.dir); const plan = S.planAdd(repo, "all");
  assert.deepEqual(plan.sensitive.map((s) => s.path).sort(), [".env", "certs/server.pem", "deploy/id_rsa", "src/conf.ts"]);
  assert.ok(!plan.sensitive.some((s) => s.path === ".env.example"));
  const refused = S.executeAdd(repo, plan); assert.equal(refused.ok, false); assert.equal(refused.refused.length, 4); assert.deepEqual(getStatus(repo).staged, [], "nothing was staged — not even the harmless file");
  const some = S.executeAdd(repo, plan, { allowSensitive: [".env"] }); assert.equal(some.ok, false, "allowing one is not allowing all");
  const all = S.executeAdd(repo, plan, { allowSensitive: plan.sensitive.map((s) => s.path) }); assert.ok(all.ok); assert.ok(getStatus(repo).staged.some((e) => e.path === ".env"));
});
test("add (CLI): non-interactive `add .` never stages .env; --allow-sensitive does, by name", () => {
  const w = world(); write(w.dir, ".env", "A=1\n"); write(w.dir, "ok.ts");
  const r = oath(w.dir, ["add", "."]); assert.equal(r.code, 1); assert.match(r.out, /Refusing to stage secret-class files/); assert.equal(w.sh("diff", "--cached", "--name-only").stdout, "");
  const ok = oath(w.dir, ["add", ".", "--allow-sensitive", ".env"]); assert.equal(ok.code, 0); assert.deepEqual(w.sh("diff", "--cached", "--name-only").stdout.trim().split("\n").sort(), [".env", "ok.ts"]);
});
test("add: oversized changes warn and need an explicit override", () => {
  const w = world(); for (let i = 0; i < 205; i++) write(w.dir, `many/f${i}.txt`, `${i}\n`);
  const repo = openRepo(w.dir); const plan = S.planAdd(repo, ["many"]); assert.ok(plan.oversized.some((o) => /205 files/.test(o)));
  const r = S.executeAdd(repo, plan); assert.equal(r.ok, false); assert.match(r.error, /allow-oversize/);
  assert.ok(S.executeAdd(repo, plan, { allowOversize: true }).ok);
  const w2 = world(); write(w2.dir, "big.bin", "x".repeat(1_100_000)); assert.ok(S.planAdd(openRepo(w2.dir), "all").oversized[0].startsWith("big.bin"));
});
test("add: .aether/ is never staged, COFFIN.md warns, bad targets and conflicts are rejected", () => {
  const w = world(); write(w.dir, ".aether/x.json", "{}"); write(w.dir, "COFFIN.md", "c"); write(w.dir, "ok.ts"); const repo = openRepo(w.dir);
  const plan = S.planAdd(repo, "all"); assert.ok(!plan.files.some((f) => f.path.startsWith(".aether"))); assert.ok(plan.warnings.some((x) => /COFFIN/.test(x)));
  for (const bad of [["../x"], [""], ["a\0b"], ["/etc/passwd"]]) assert.ok(S.planAdd(repo, bad).blocked, JSON.stringify(bad));
  assert.match(S.planAdd(repo, ["nothing-here.ts"]).blocked, /Nothing to stage/);
  const c = world({ "f.txt": "base\n" }); c.sh("switch", "-qc", "s"); write(c.dir, "f.txt", "s\n"); c.sh("commit", "-qam", "feat: s side for conflict"); c.sh("switch", "-q", "main"); write(c.dir, "f.txt", "m\n"); c.sh("commit", "-qam", "feat: m side for conflict"); c.sh("merge", "s");
  assert.match(S.planAdd(openRepo(c.dir), "all").blocked, /conflicts/i);
});
test("unstage: index only — the work tree keeps your edits; works on an unborn repo too", () => {
  const w = world({ "a.ts": "a\n" }); write(w.dir, "a.ts", "edited\n"); write(w.dir, "n.ts", "n\n"); w.sh("add", "-A"); const repo = openRepo(w.dir);
  const r = S.executeUnstage(repo, S.planUnstage(repo, ["a.ts"])); assert.ok(r.ok);
  assert.equal(fs.readFileSync(path.join(w.dir, "a.ts"), "utf-8"), "edited\n"); const s = getStatus(repo); assert.deepEqual(s.staged.map((e) => e.path), ["n.ts"]); assert.deepEqual(s.unstaged.map((e) => e.path), ["a.ts"]);
  const d = tmp(); git(d, "init", "-q"); ident(d); write(d, "u.ts"); git(d, "add", "u.ts"); const ur = openRepo(d);
  assert.ok(S.executeUnstage(ur, S.planUnstage(ur, ["u.ts"])).ok); assert.deepEqual(getStatus(ur).staged, []); assert.equal(fs.existsSync(path.join(d, "u.ts")), true);
  assert.ok(S.planUnstage(repo, ["zzz"]).blocked); assert.ok(S.planUnstage(repo, []).blocked);
});
test("review: staged diff, stat, and secret findings (even if staged outside OATH)", () => {
  const w = world(); write(w.dir, "a.ts", "const t = 'ghp_" + "k".repeat(30) + "';\n"); write(w.dir, ".env", "A=1\n"); w.sh("add", "-A");
  const rv = S.reviewStaged(openRepo(w.dir)); assert.equal(rv.files.length, 2); assert.ok(rv.secretFindings.some((f) => f.path === "a.ts")); assert.ok(rv.secretFindings.some((f) => f.path === ".env"));
  assert.ok(!rv.diff.includes("ghp_kkkk") && !JSON.stringify(rv.secretFindings).includes("ghp_kkkk"));
});

// ───────────────────────────── BRANCH ─────────────────────────────
test("branch: names are validated (git check-ref-format + our own rules)", () => {
  const repo = openRepo(world().dir);
  for (const bad of ["a..b", "a b", "-x", "x.lock", "a@{b", "a~1", "a:b", "", "a/", "/a", "a\\b", "@", "a^b", "x".repeat(201), "a?b", "a*b", "a[b"]) assert.ok(B.validateBranchName(repo, bad), JSON.stringify(bad));
  for (const good of ["feature/autopilot", "fix-123", "release/1.2.3", "user/name/topic", "日本語"]) assert.equal(B.validateBranchName(repo, good), null, good);
});
test("branch (CLI): create, switch, create-and-switch, and the error cases", () => {
  const w = world();
  assert.equal(oath(w.dir, ["branch", "feature/one"]).code, 0); assert.equal(w.sh("branch", "--show-current").stdout.trim(), "main", "create does not switch");
  assert.equal(oath(w.dir, ["branch", "--switch", "feature/one"]).code, 0); assert.equal(w.sh("branch", "--show-current").stdout.trim(), "feature/one");
  assert.equal(oath(w.dir, ["branch", "--create-and-switch", "feature/autopilot"]).code, 0); assert.equal(w.sh("branch", "--show-current").stdout.trim(), "feature/autopilot");
  assert.match(oath(w.dir, ["branch", "feature/one"]).out, /already exists/); assert.match(oath(w.dir, ["branch", "--switch", "nope"]).out, /does not exist/); assert.match(oath(w.dir, ["branch", "bad..name"]).out, /not a valid/);
  assert.match(oath(w.dir, ["branch", "--switch", "feature/autopilot"]).out, /Already on/);
});
test("branch: a switch that would overwrite uncommitted work is BLOCKED and the work is preserved", () => {
  const w = world({ "f.txt": "base\n", "g.txt": "g\n" }); w.sh("switch", "-qc", "other"); write(w.dir, "f.txt", "other\n"); w.sh("commit", "-qam", "feat: other branch edits f for the collision test"); w.sh("switch", "-q", "main");
  write(w.dir, "f.txt", "MY UNCOMMITTED WORK\n"); const repo = openRepo(w.dir); const plan = B.planBranch(repo, { mode: "switch", name: "other" });
  assert.match(plan.blocked, /would overwrite/); assert.deepEqual(plan.collisions, ["f.txt"]);
  const r = B.executeBranch(repo, plan); assert.equal(r.ok, false); assert.equal(fs.readFileSync(path.join(w.dir, "f.txt"), "utf-8"), "MY UNCOMMITTED WORK\n"); assert.equal(w.sh("branch", "--show-current").stdout.trim(), "main");
  const cli = oath(w.dir, ["branch", "--switch", "other"]); assert.equal(cli.code, 1); assert.match(cli.out, /never discards/);
  // a NON-conflicting dirty file is carried along
  fs.writeFileSync(path.join(w.dir, "f.txt"), "base\n"); write(w.dir, "g.txt", "carried\n"); const ok = B.planBranch(repo, { mode: "switch", name: "other" }); assert.ok(!ok.blocked && ok.willCarryChanges);
  assert.ok(B.executeBranch(repo, ok).ok); assert.equal(fs.readFileSync(path.join(w.dir, "g.txt"), "utf-8"), "carried\n");
});
test("branch: uncommitted changes come along on create-and-switch; remote-only branches get a tracking branch; unborn repos", () => {
  const w = world(); write(w.dir, "wip.ts", "wip\n"); const repo = openRepo(w.dir);
  const p = B.planBranch(repo, { mode: "create-switch", name: "feature/wip" }); assert.ok(p.willCarryChanges && p.warnings.length); assert.ok(B.executeBranch(repo, p).ok); assert.equal(fs.existsSync(path.join(w.dir, "wip.ts")), true);
  const o = other(w.bare); git(o, "switch", "-qc", "remote-only"); write(o, "r.ts"); git(o, "add", "-A"); git(o, "commit", "-qm", "feat: remote only branch"); git(o, "push", "-q", "-u", "origin", "remote-only"); w.sh("fetch", "-q");
  const sp = B.planBranch(repo, { mode: "switch", name: "remote-only" }); assert.ok(!sp.blocked && sp.warnings.some((x) => /remote/.test(x))); assert.ok(B.executeBranch(repo, sp).ok); assert.equal(w.sh("branch", "--show-current").stdout.trim(), "remote-only");
  const d = tmp(); git(d, "init", "-q", "-b", "main"); ident(d); const ur = openRepo(d);
  assert.match(B.planBranch(ur, { mode: "create", name: "x" }).blocked, /no commits/); assert.ok(!B.planBranch(ur, { mode: "create-switch", name: "feature/first" }).blocked);
});
test("branch: conflicts or an in-progress merge block branch changes", () => {
  const c = world({ "f.txt": "base\n" }); c.sh("switch", "-qc", "s"); write(c.dir, "f.txt", "s\n"); c.sh("commit", "-qam", "feat: s side for branch conflict"); c.sh("switch", "-q", "main"); write(c.dir, "f.txt", "m\n"); c.sh("commit", "-qam", "feat: m side for branch conflict"); c.sh("merge", "s");
  assert.match(B.planBranch(openRepo(c.dir), { mode: "create-switch", name: "x" }).blocked, /conflicts/);
});

// ───────────────────────────── COMMIT ─────────────────────────────
test("commit: preview blocks nothing-staged, weak messages, strict violations, secrets and missing identity", { skip: process.platform === "win32" ? "the missing-identity path depends on POSIX git config discovery" : false }, () => {
  const w = world(); const repo = openRepo(w.dir);
  assert.match(C.planCommit(repo, { message: "feat: add parser module" }).blocked, /Nothing is staged/);
  write(w.dir, "a.ts"); w.sh("add", "a.ts");
  assert.match(C.planCommit(repo, { message: "fix bug" }).blocked, /reject/); assert.match(C.planCommit(repo, { message: "added the parser module for configs", strict: true }).blocked, /Conventional/);
  assert.equal(C.planCommit(repo, { message: "feat: add parser module" }).blocked, undefined);
  const forced = C.planCommit(repo, { message: "fix bug", force: true }); assert.ok(forced.curse && !forced.blocked);
  write(w.dir, "s.ts", "const k='ghp_" + "m".repeat(30) + "';\n"); w.sh("add", "s.ts");
  assert.match(C.planCommit(repo, { message: "feat: add parser module" }).blocked, /contain secrets/); assert.equal(C.planCommit(repo, { message: "feat: add parser module", allowSecrets: true }).blocked, undefined);
  const saved = { ...process.env }; process.env.GIT_CONFIG_GLOBAL = os.devNull; process.env.GIT_CONFIG_NOSYSTEM = "1"; w.sh("config", "--unset", "user.name");
  try { assert.match(C.planCommit(repo, { message: "feat: add parser module", allowSecrets: true }).blocked, /no user\.name/); } finally { process.env = saved; }
});
test("commit: execution needs an approval, is guarded against index changes after the preview, and the curse path adds a trailer", () => {
  const w = world(); const repo = openRepo(w.dir); write(w.dir, "a.ts"); w.sh("add", "a.ts"); const plan = C.planCommit(repo, { message: "feat: add parser module" });
  assert.throws(() => C.executeCommit(repo, plan, undefined), PolicyDenied);
  write(w.dir, "b.ts"); w.sh("add", "b.ts"); assert.match(C.executeCommit(repo, plan, grantSync("git.commit")).error, /changed since the preview/); assert.equal(w.sh("rev-list", "--count", "HEAD").stdout.trim(), "1");
  const fresh = C.planCommit(repo, { message: "feat: add parser module" }); const r = C.executeCommit(repo, fresh, grantSync("git.commit")); assert.ok(r.ok && r.sha); assert.equal(w.sh("log", "-1", "--format=%s").stdout.trim(), "feat: add parser module");
  write(w.dir, "c.ts"); w.sh("add", "c.ts"); const weak = C.planCommit(repo, { message: "fix bug", force: true }); assert.ok(C.executeCommit(repo, weak, grantSync("git.commit")).ok); assert.match(w.sh("log", "-1", "--format=%B").stdout, /Cursed-By: aether/);
});
test("commit: multi-line messages and shell metacharacters are committed literally", () => {
  const w = world(); const repo = openRepo(w.dir); write(w.dir, "a.ts"); w.sh("add", "a.ts"); const marker = path.join(w.dir, "pwned");
  const msg = `feat(auth): add $(touch ${marker}) support\n\nbody with \`backticks\` and "quotes"; rm -rf /`; const plan = C.planCommit(repo, { message: msg });
  assert.ok(C.executeCommit(repo, plan, grantSync("git.commit")).ok); assert.equal(fs.existsSync(marker), false); assert.equal(w.sh("log", "-1", "--format=%B").stdout.trim(), msg);
});
test("commit (CLI): needs --yes outside a terminal (exit 2, nothing committed); invalid and strict messages exit 1", () => {
  const w = world(); write(w.dir, "a.ts"); w.sh("add", "a.ts"); const before = w.sh("rev-parse", "HEAD").stdout;
  const pend = oath(w.dir, ["commit", "-m", "feat: add parser module"]); assert.equal(pend.code, 2); assert.match(pend.out, /Approval required/); assert.equal(w.sh("rev-parse", "HEAD").stdout, before);
  assert.equal(oath(w.dir, ["commit", "-m", "fix bug", "--yes"]).code, 1); assert.equal(w.sh("rev-parse", "HEAD").stdout, before);
  assert.equal(oath(w.dir, ["commit", "-m", "added a parser module for configs", "--strict", "--yes"]).code, 1);
  assert.match(oath(w.dir, ["commit", "--yes"]).out, /No message given/);
  const ok = oath(w.dir, ["commit", "-m", "feat: add autonomous repair", "--yes"]); assert.equal(ok.code, 0); assert.match(ok.out, /Committed/); assert.equal(w.sh("log", "-1", "--format=%s").stdout.trim(), "feat: add autonomous repair");
  assert.match(oath(w.dir, ["commit", "-m", "feat: add parser module", "--yes"]).out, /Nothing is staged/);
});
test("commit (config): .aether/config.json can require Conventional Commits; untrusted values are type-checked", () => {
  const w = world(); write(w.dir, ".aether/config.json", JSON.stringify({ oath: { conventional: true } })); write(w.dir, "a.ts"); w.sh("add", "a.ts");
  assert.equal(C.loadOathConfig(w.dir, {}).conventional, true); assert.equal(oath(w.dir, ["commit", "-m", "added the parser module for configs", "--yes"]).code, 1);
  write(w.dir, ".aether/config.json", JSON.stringify({ oath: { conventional: "yes" } })); assert.equal(C.loadOathConfig(w.dir, {}).conventional, false); write(w.dir, ".aether/config.json", "{not json"); assert.equal(C.loadOathConfig(w.dir, {}).conventional, false);
  assert.equal(C.loadOathConfig(w.dir, { AETHER_OATH_STRICT: "1" }).conventional, true);
});
test("commit suggestions: local ones always validate; AI ones are validated, filtered and optional; provider failure degrades", async () => {
  const w = world(); write(w.dir, "src/auth/login.ts", "x\n"); w.sh("add", "-A"); const repo = openRepo(w.dir);
  const local = await C.analyzeStaged(repo, new NoProvider(), true); assert.ok(local.suggestions.length >= 1 && local.suggestions.every((s) => s.source === "local")); assert.equal(local.aiUsed, false);
  const ai = new ScriptedProvider(() => JSON.stringify({ messages: ["feat(auth): add login module", "fix bug", "x".repeat(90), "chore(auth): tidy login flow\ninjected"] }));
  const r = await C.analyzeStaged(repo, ai, true); assert.equal(r.aiUsed, true); assert.deepEqual(r.suggestions.filter((s) => s.source === "ai").map((s) => s.message), ["feat(auth): add login module"]);
  assert.ok(!ai.calls[0].user.includes("ghp_"));
  const boom = await C.analyzeStaged(repo, new ScriptedProvider(() => { throw new Error("503 upstream"); }), true); assert.equal(boom.aiUsed, false); assert.match(boom.aiError, /503/); assert.ok(boom.suggestions.length >= 1);
  const junk = await C.analyzeStaged(repo, new ScriptedProvider(() => "not json at all"), true); assert.equal(junk.aiUsed, false); assert.ok(junk.suggestions.length >= 1);
});

// ───────────────────────────── PUSH ─────────────────────────────
function commitOn(w, file, msg) { write(w.dir, file, `${file}\n`); w.sh("add", file); const repo = openRepo(w.dir); const r = C.executeCommit(repo, C.planCommit(repo, { message: msg }), grantSync("git.commit")); assert.ok(r.ok, JSON.stringify(r)); }
test("push: a new branch pushes with -u to a LOCAL bare remote, and tracking is configured", () => {
  const w = world(); w.sh("switch", "-qc", "feature/autopilot"); commitOn(w, "a.ts", "feat: add autonomous repair"); const repo = openRepo(w.dir);
  const plan = P.planPush(repo, {}); assert.equal(plan.remote, "origin"); assert.equal(plan.branch, "feature/autopilot"); assert.ok(plan.setUpstream && plan.createsRemoteBranch); assert.deepEqual(plan.argv, ["push", "-u", "origin", "feature/autopilot"]); assert.equal(plan.commits.length, 1);
  assert.equal(w.remoteRef("refs/heads/feature/autopilot"), "", "nothing pushed by planning");
  const r = P.executePush(repo, plan, grantSync("git.push", P.pushBinding(plan))); assert.ok(r.ok, r.output); assert.equal(w.remoteRef("refs/heads/feature/autopilot"), w.sh("rev-parse", "HEAD").stdout.trim());
  assert.equal(getStatus(repo).upstream, "origin/feature/autopilot"); assert.equal(getStatus(repo).ahead, 0);
  assert.equal(P.planPush(repo, {}).blockedKind, "up_to_date");
});
test("push: existing upstream, explicit remote and branch, and push is impossible without an approval", () => {
  const w = world(); commitOn(w, "a.ts", "feat: add first change"); commitOn(w, "b.ts", "feat: add second change"); const repo = openRepo(w.dir);
  const plan = P.planPush(repo, { remote: "origin", branch: "main" }); assert.equal(plan.setUpstream, false); assert.equal(plan.ahead, 2); assert.deepEqual(plan.argv, ["push", "origin", "main"]);
  assert.throws(() => P.executePush(repo, plan, undefined), PolicyDenied); assert.notEqual(w.remoteRef("refs/heads/main"), w.sh("rev-parse", "HEAD").stdout.trim());
  assert.ok(P.executePush(repo, plan, grantSync("git.push", P.pushBinding(plan))).ok); assert.equal(w.remoteRef("refs/heads/main"), w.sh("rev-parse", "HEAD").stdout.trim());
});
test("push: non-fast-forward is detected after a fetch (diverged) and EXPLAINED when git rejects it — never forced", () => {
  const w = world(); commitOn(w, "mine.ts", "feat: my local change"); const o = other(w.bare); write(o, "theirs.ts"); git(o, "add", "-A"); git(o, "commit", "-qm", "feat: their change"); git(o, "push", "-q");
  const repo = openRepo(w.dir); const stale = P.planPush(repo, {}); assert.equal(stale.blocked, undefined); assert.ok(stale.stale);
  const rej = P.executePush(repo, stale, grantSync("git.push", P.pushBinding(stale))); assert.equal(rej.ok, false); assert.equal(rej.error.kind, "non_fast_forward"); assert.match(rej.error.message, /never force-pushes/);
  assert.notEqual(w.remoteRef("refs/heads/main"), w.sh("rev-parse", "HEAD").stdout.trim(), "the remote was not overwritten");
  const f = P.fetchRemote(repo, "origin", grantSync("git.fetch")); assert.ok(f.ok); const d = P.planPush(repo, {}); assert.equal(d.blockedKind, "diverged"); assert.match(d.blocked, /diverged \(1 ahead, 1 behind\)/);
});
test("push: remote missing, branch missing, no remote, ambiguous remotes, detached HEAD, invalid and ambiguous names", () => {
  const w = world(); const repo = openRepo(w.dir);
  assert.equal(P.planPush(repo, { remote: "nope" }).blockedKind, "remote_missing"); assert.match(P.planPush(repo, { remote: "nope" }).blocked, /available: origin/);
  assert.equal(P.planPush(repo, { branch: "ghost" }).blockedKind, "branch_missing"); assert.equal(P.planPush(repo, { branch: "bad..name" }).blockedKind, "invalid_branch");
  w.sh("remote", "add", "backup", w.bare); w.sh("config", "--unset", "branch.main.remote"); w.sh("remote", "rename", "origin", "alpha"); assert.equal(P.planPush(repo, {}).blockedKind, "needs_remote");
  const bare = tmp(); git(bare, "init", "-q", "-b", "main"); ident(bare); write(bare, "a.ts"); git(bare, "add", "-A"); git(bare, "commit", "-qm", "chore: seed"); assert.equal(P.planPush(openRepo(bare), {}).blockedKind, "no_remote");
  w.sh("remote", "rename", "alpha", "origin"); w.sh("checkout", "-q", "--detach", "HEAD"); assert.equal(P.planPush(repo, {}).blockedKind, "detached"); w.sh("switch", "-q", "main");
  w.sh("tag", "dup"); w.sh("branch", "dup"); assert.equal(P.planPush(repo, { branch: "dup" }).blockedKind, "ambiguous_ref");
});
test("push: force, delete, mirror, refspecs and URL targets are DENIED at the executor; the remote never changes", () => {
  const w = world(); commitOn(w, "a.ts", "feat: add a change"); const repo = openRepo(w.dir); const head = w.remoteRef("refs/heads/main");
  for (const a of [["push", "--force", "origin", "main"], ["push", "-f", "origin", "main"], ["push", "--force-with-lease", "origin", "main"], ["push", "origin", "+main"], ["push", "--delete", "origin", "main"], ["push", "origin", "main:other"], ["push", w.bare, "main"], ["push", "--mirror", "origin"], ["reset", "--hard"], ["clean", "-fd"]]) assert.throws(() => repo.g.run(a, { approvedKind: "git.push:forged" }), PolicyDenied, a.join(" "));
  assert.equal(w.remoteRef("refs/heads/main"), head); assert.equal(w.sh("rev-list", "--count", "HEAD").stdout.trim(), "2");
  const recs = AuditLog.read(repo.audit.file).filter((r) => r.kind === "git.denied"); assert.ok(recs.length >= 10, "denials are audited");
  const cli = oath(w.dir, ["push", "--force"]); assert.equal(cli.code, 1); assert.match(cli.out, /unknown option/i);
});
test("push (CLI): needs --yes outside a terminal (exit 2, nothing pushed); --dry-run pushes nothing; --yes pushes", () => {
  const w = world(); w.sh("switch", "-qc", "feature/cli"); commitOn(w, "a.ts", "feat: add cli push test");
  const pend = oath(w.dir, ["push"]); assert.equal(pend.code, 2); assert.match(pend.out, /Approval required/); assert.equal(w.remoteRef("refs/heads/feature/cli"), "");
  const dry = oath(w.dir, ["push", "origin", "feature/cli", "--dry-run"]); assert.equal(dry.code, 0); assert.match(dry.out, /git push -u origin feature\/cli/); assert.equal(w.remoteRef("refs/heads/feature/cli"), "");
  const go = oath(w.dir, ["push", "origin", "feature/cli", "--yes"]); assert.equal(go.code, 0, go.out); assert.equal(w.remoteRef("refs/heads/feature/cli"), w.sh("rev-parse", "HEAD").stdout.trim());
  assert.equal(oath(w.dir, ["push", "--yes"]).code, 0, "up to date is not an error");
  assert.equal(oath(w.dir, ["push", "ghost", "--yes"]).code, 1);
});
test("push: credentials embedded in a remote URL never reach the terminal, the audit log or an error message", () => {
  const w = world(); const secret = "Sup3rS3cretT0ken"; w.sh("remote", "set-url", "origin", `https://alice:${secret}@127.0.0.1:1/o/r.git`); commitOn(w, "a.ts", "feat: add a change");
  const r = oath(w.dir, ["push", "--yes"]); assert.equal(r.code, 1); assert.ok(!r.out.includes(secret), r.out); assert.match(r.out, /credentials/i);
  const audit = fs.readdirSync(path.join(w.dir, ".aether", "audit")).map((f) => fs.readFileSync(path.join(w.dir, ".aether", "audit", f), "utf-8")).join(""); assert.ok(!audit.includes(secret));
});
test("explainPushError: classifies the common failures", () => {
  const k = (s, t) => P.explainPushError(s, t).kind;
  assert.equal(k("! [rejected] main -> main (non-fast-forward)"), "non_fast_forward"); assert.equal(k("! [rejected] main -> main (fetch first)"), "non_fast_forward");
  assert.equal(k("remote: error: GH006: Protected branch update failed"), "protected_branch"); assert.equal(k("fatal: Authentication failed for 'https://x'"), "auth");
  assert.equal(k("git@github.com: Permission denied (publickey)."), "auth"); assert.equal(k("fatal: could not read Username for 'https://x': terminal prompts disabled"), "auth");
  assert.equal(k("fatal: repository 'https://x/y.git/' not found"), "remote_not_found"); assert.equal(k("fatal: Could not resolve host: github.com"), "network");
  assert.equal(k("whatever", true), "timeout"); assert.equal(k(""), "unknown");
  assert.ok(!P.explainPushError("fatal: unable to access 'https://u:ghp_" + "a".repeat(30) + "@h/'").message.includes("ghp_aaaa"));
});

// ───────────────────────────── SHIP ─────────────────────────────
test("ship: stage → review → commit → push to a specified remote branch (the end-to-end OATH workflow)", () => {
  const w = world(); write(w.dir, "src/index.ts", "export const a = 1;\n"); write(w.dir, "README.md", "# hi\nmore\n");
  const r = oath(w.dir, ["ship", "--all", "--branch", "feature/autopilot", "--remote", "origin", "-m", "feat: add autonomous repair", "--yes"]);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /Shipped/);
  assert.equal(w.remoteRef("refs/heads/feature/autopilot"), w.sh("rev-parse", "HEAD").stdout.trim()); assert.equal(w.sh("log", "-1", "--format=%s").stdout.trim(), "feat: add autonomous repair");
  assert.equal(w.remoteRef("refs/heads/main"), w.sh("rev-parse", "main").stdout.trim(), "main was not touched"); assert.equal(w.sh("rev-parse", "--abbrev-ref", "@{u}").stdout.trim(), "origin/feature/autopilot");
  assert.equal(getStatus(openRepo(w.dir)).clean, true);
  const repo = openRepo(w.dir); const recs = AuditLog.read(repo.audit.file); for (const k of ["oath.ship.start", "oath.branch", "oath.add", "oath.commit", "oath.push", "approval.approved"]) assert.ok(recs.some((x) => x.kind === k), k);
  assert.equal(AuditLog.verify(repo.audit.file).ok, true);
});
test("ship: without --yes and outside a terminal it STOPS at the commit approval — nothing committed, nothing pushed", () => {
  const w = world(); write(w.dir, "a.ts"); const head = w.sh("rev-parse", "HEAD").stdout;
  const r = oath(w.dir, ["ship", "--all", "--branch", "feature/x", "--remote", "origin", "-m", "feat: add parser module"]); assert.equal(r.code, 2); assert.match(r.out, /pending_approval/);
  assert.equal(w.sh("rev-parse", "HEAD").stdout, head); assert.equal(w.remoteRef("refs/heads/feature/x"), ""); assert.equal(w.sh("branch", "--show-current").stdout.trim(), "feature/x", "branch step is a harmless local step");
});
test("ship --dry-run plans every step and changes nothing (fingerprint identical)", () => {
  const w = world(); write(w.dir, "a.ts"); write(w.dir, "b.ts"); const before = fingerprint(w.dir); const branches = w.sh("branch").stdout;
  const r = oath(w.dir, ["ship", "--all", "--branch", "feature/dry", "--remote", "origin", "-m", "feat: add dry run feature", "--dry-run"]); assert.equal(r.code, 0, r.out); assert.match(r.out, /planned/); assert.match(r.out, /Dry run/);
  assert.equal(fingerprint(w.dir), before); assert.equal(w.sh("branch").stdout, branches); assert.equal(w.remoteRef("refs/heads/feature/dry"), "");
});
test("ship: refuses secrets (nothing staged, nothing committed), nothing-to-stage, weak messages, conflicts, detached HEAD", () => {
  const w = world(); write(w.dir, ".env", "TOKEN=abcdefghij\n"); write(w.dir, "ok.ts"); const head = w.sh("rev-parse", "HEAD").stdout;
  const s = oath(w.dir, ["ship", "--all", "-m", "feat: add things safely", "--yes"]); assert.equal(s.code, 1); assert.match(s.out, /secret-class/); assert.equal(w.sh("diff", "--cached", "--name-only").stdout, ""); assert.equal(w.sh("rev-parse", "HEAD").stdout, head);
  fs.unlinkSync(path.join(w.dir, ".env")); fs.unlinkSync(path.join(w.dir, "ok.ts")); const n = oath(w.dir, ["ship", "-m", "feat: add things safely", "--yes"]); assert.equal(n.code, 1); assert.match(n.out, /nothing staged/);
  write(w.dir, "ok.ts"); assert.equal(oath(w.dir, ["ship", "--all", "-m", "fix bug", "--yes"]).code, 1); assert.equal(w.sh("rev-parse", "HEAD").stdout, head);
  w.sh("checkout", "-q", "--detach", "HEAD"); assert.match(oath(w.dir, ["ship", "--all", "-m", "feat: add things safely", "--yes"]).out, /detached/);
});
test("ship: generated message (no -m) passes the validator; --no-push stops after the commit; shipping nothing is blocked", () => {
  const w = world(); write(w.dir, "src/auth/login.ts"); const r = oath(w.dir, ["ship", "--all", "--no-push", "--yes"]); assert.equal(r.code, 0, r.out); assert.match(r.out, /Committed/);
  assert.equal(require("../dist/core/oath.js").validateCommit(w.sh("log", "-1", "--format=%s").stdout.trim(), true).passed, true); assert.equal(w.remoteRef("refs/heads/main") === w.sh("rev-parse", "HEAD").stdout.trim(), false);
  const none = oath(w.dir, ["ship", "--files", "nothing.ts", "--yes"]); assert.equal(none.code, 1); assert.match(none.out, /Nothing to stage|nothing staged/i);
});
test("ship: fails to push cleanly (non-fast-forward) after committing, with the commit kept and the explanation shown", () => {
  const w = world(); const o = other(w.bare); write(o, "theirs.ts"); git(o, "add", "-A"); git(o, "commit", "-qm", "feat: their change"); git(o, "push", "-q");
  write(w.dir, "mine.ts"); const r = oath(w.dir, ["ship", "--all", "-m", "feat: add my change", "--yes"]); assert.equal(r.code, 1); assert.match(r.out, /non-fast-forward/); assert.equal(w.sh("log", "-1", "--format=%s").stdout.trim(), "feat: add my change");
});

// ───────────────────────────── GUIDED ─────────────────────────────
const sink = () => { const lines = []; const f = (s) => lines.push(s); return { lines, out: { heading: f, info: f, ok: f, warn: f, fail: f, code: f } }; };
test("guided: the 11-step flow stages, reviews, branches, commits and pushes with scripted answers", async () => {
  const w = world(); write(w.dir, "src/a.ts", "a\n"); write(w.dir, "src/b.ts", "b\n"); const repo = openRepo(w.dir); const o = sink();
  const p = new ScriptedPrompter(["Choose files", "default", true, "Create and switch", "feature/guided", 0, "", 0, ""]);
  const r = await guided(repo, { provider: new NoProvider(), gateway: gw(repo, { decider: () => true }), prompter: p, out: o.out });
  assert.equal(r.ok, true, JSON.stringify(r.steps)); assert.equal(r.pushed, true);
  assert.deepEqual(r.steps.map((s) => s.name), ["inspect", "stage", "review", "branch", "commit", "push"]);
  assert.equal(w.remoteRef("refs/heads/feature/guided"), w.sh("rev-parse", "HEAD").stdout.trim()); assert.equal(w.sh("show", "--name-only", "--format=", "HEAD").stdout.trim().split("\n").sort().join(), "src/a.ts,src/b.ts");
  for (let i = 1; i <= 11; i++) assert.ok(o.lines.some((l) => l.startsWith(`${i}/11`)), `step ${i} was announced`);
});
test("guided: every step can be skipped and then nothing changes", async () => {
  const w = world(); write(w.dir, "a.ts"); const repo = openRepo(w.dir); const before = fingerprint(w.dir);
  const r = await guided(repo, { provider: new NoProvider(), gateway: gw(repo, { decider: () => true }), prompter: new ScriptedPrompter(["Skip", "Skip", "Skip"]), out: sink().out });
  assert.equal(r.pushed, false); assert.equal(fingerprint(w.dir), before); assert.equal(w.sh("rev-parse", "HEAD").stdout, w.sh("rev-parse", "origin/main").stdout);
});
test("guided: a sensitive file the user does not explicitly confirm is never staged; the user can stop at the diff review", async () => {
  const w = world(); write(w.dir, ".env", "A=1\n"); write(w.dir, "ok.ts"); const repo = openRepo(w.dir);
  const p = new ScriptedPrompter(["Choose files", ["ok.ts", ".env"], false, false]); const o = sink();
  const r = await guided(repo, { provider: new NoProvider(), gateway: gw(repo, { decider: () => true }), prompter: p, out: o.out });
  assert.deepEqual(getStatus(repo).staged.map((e) => e.path), ["ok.ts"]); assert.ok(o.lines.some((l) => /\.env: environment file/.test(l))); assert.equal(r.ok, false); assert.equal(r.stoppedAt, "review");
});
test("guided: declined approvals execute nothing; a weak message can be edited; the push needs its own approval", async () => {
  const w = world(); write(w.dir, "a.ts"); const repo = openRepo(w.dir); const head = w.sh("rev-parse", "HEAD").stdout;
  const no = await guided(repo, { provider: new NoProvider(), gateway: gw(repo, { decider: () => false }), prompter: new ScriptedPrompter(["Everything", true, "Stay on", 0, ""]), out: sink().out });
  assert.equal(no.ok, false); assert.equal(no.stoppedAt, "commit"); assert.equal(w.sh("rev-parse", "HEAD").stdout, head);
  let n = 0; const onlyCommit = (req) => (++n === 1);
  const r2 = await guided(repo, { provider: new NoProvider(), gateway: gw(repo, { decider: onlyCommit }), prompter: new ScriptedPrompter([true, "Stay on", "Write my own", "fix bug", "Edit the message", "feat: add the parser module", 0, ""]), out: sink().out });
  assert.equal(r2.steps.find((s) => s.name === "commit").status, "done"); assert.equal(r2.steps.find((s) => s.name === "push").status, "denied"); assert.equal(w.remoteRef("refs/heads/main"), head.trim());
});

// ───────────────────────────── regressions ─────────────────────────────
test("A3 regression: a natural-language request that sounds like a commit never creates one", () => {
  const w = world(); write(w.dir, "a.ts"); w.sh("add", "a.ts"); const head = w.sh("rev-parse", "HEAD").stdout;
  const r = spawnSync(process.execPath, [CLI, "commit: feat(parser): add token parser module"], { cwd: w.dir, encoding: "utf-8", input: "", env: { ...process.env, NEBIUS_API_KEY: "" } });
  assert.match(strip(r.stdout), /Nothing was committed/); assert.equal(w.sh("rev-parse", "HEAD").stdout, head);
});
test("F3 regression: after `--` a message is a message, even if it is named like a subcommand", () => {
  const w = world(); write(w.dir, "a.ts"); w.sh("add", "a.ts"); const head = w.sh("rev-parse", "HEAD").stdout;
  for (const m of ["push", "ship", "commit", "add", "status", "branch"]) { const r = oath(w.dir, ["--no-commit", "--", m]); assert.match(r.out, /not an acceptable sacrifice/, m); }
  assert.equal(w.sh("rev-parse", "HEAD").stdout, head); assert.equal(w.remoteRef("refs/heads/push"), "");
});
test("legacy forms keep working: validate-only, --force curse commit, and the commit-msg hook", () => {
  const w = world(); write(w.dir, "a.ts"); w.sh("add", "a.ts");
  assert.equal(oath(w.dir, ["--no-commit", "feat: add the parser module"]).code, 0); assert.equal(oath(w.dir, ["--no-commit", "fix bug"]).code, 1);
  assert.equal(oath(w.dir, ["--install-hook"]).code, 0); assert.notEqual(w.sh("commit", "-m", "fix bug").status, 0); assert.equal(w.sh("commit", "-m", "feat: add the parser module for hooks").status, 0);
  write(w.dir, "b.ts"); w.sh("add", "b.ts"); const f = oath(w.dir, ["-f", "wip things"]); assert.equal(f.code, 0, f.out); assert.match(w.sh("log", "-1", "--format=%B").stdout, /Cursed-By/);
});
