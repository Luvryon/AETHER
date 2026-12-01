// P0 regression tests: the Git foundation OATH and the sandbox are built on.
// Every repository here is a throw-away temp directory; nothing touches a real repo or remote.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const G = require("../dist/lib/git.js");
const P = require("../dist/core/gitparse.js");

function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-git-"));
  const sh = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf-8" });
  sh("init", "-q"); sh("config", "user.email", "t@t.t"); sh("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
  sh("add", "-A"); sh("commit", "-qm", "chore: seed commit for tests");
  return { dir, sh };
}

test("parseStatusZ: splits staged/unstaged columns and reads rename source after destination", () => {
  const raw = "M  a.ts\0 M b.ts\0?? c.ts\0R  new name.ts\0old name.ts\0UU conflict.ts\0";
  const e = P.parseStatusZ(raw);
  assert.deepEqual(e.map((x) => [x.x, x.y, x.path]), [["M", " ", "a.ts"], [" ", "M", "b.ts"], ["?", "?", "c.ts"], ["R", " ", "new name.ts"], ["U", "U", "conflict.ts"]]);
  assert.equal(e[3].origPath, "old name.ts");
  assert.ok(P.isStaged(e[0]) && !P.isUnstaged(e[0]));
  assert.ok(!P.isStaged(e[1]) && P.isUnstaged(e[1]));
  assert.ok(P.isUntracked(e[2]));
  assert.ok(P.isConflict(e[4]) && !P.isConflict(e[0]));
});

test("parseStatusZ: malformed or empty input never throws", () => {
  for (const raw of ["", "\0", "x", "M", "M \0", "??", "\0\0\0", "R  only-destination\0"]) assert.doesNotThrow(() => P.parseStatusZ(raw), JSON.stringify(raw));
});

test("changedFiles: awkward file names come back exactly (regression: non-ASCII and quotes were escaped)", { skip: process.platform === "win32" ? "NTFS cannot represent \" or newline in file names" : false }, () => {
  const { dir } = tmpRepo();
  const names = ["sp ace.txt", "caf\u00e9.ts", 'quo"te.ts', "-leading-dash.ts", "new\nline.ts", "日本語.md"];
  for (const n of names) fs.writeFileSync(path.join(dir, n), "x\n");
  const got = G.changedFiles(dir).map((f) => f.file).sort();
  assert.deepEqual(got, [...names].sort());
});

test("changedFiles: statuses and renames (reports the new path), AETHER artifacts are ignored", () => {
  const { dir, sh } = tmpRepo();
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed\nmore\n");
  fs.writeFileSync(path.join(dir, "COFFIN.md"), "x");
  fs.mkdirSync(path.join(dir, ".aether")); fs.writeFileSync(path.join(dir, ".aether", "coffin.json"), "{}");
  sh("mv", "seed.txt", "renamed.txt");
  const f = G.changedFiles(dir);
  assert.deepEqual(f.map((x) => x.file), ["renamed.txt"]);
  assert.equal(f[0].status, "R");
});

test("gitRun: failure carries the exit code and the real reason (git() used to return null)", () => {
  const { dir } = tmpRepo();
  const r = G.gitRun(["push", "no-such-remote", "main"], { cwd: dir });
  assert.equal(r.ok, false);
  assert.notEqual(r.code, 0);
  assert.equal(r.timedOut, false);
  assert.match(r.stderr, /no-such-remote|does not match|does not appear/i);
});

test("gitRun: success returns exact, untrimmed stdout", () => {
  const { dir } = tmpRepo();
  const r = G.gitRun(["rev-parse", "--is-inside-work-tree"], { cwd: dir });
  assert.equal(r.ok, true);
  assert.equal(r.stdout, "true\n");
});

test("gitRun: a hung command is killed at the timeout and reported as such", () => {
  const { dir } = tmpRepo();
  const t0 = Date.now();
  const r = G.gitRun(["-c", "alias.nap=!sleep 5", "nap"], { cwd: dir, timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 4000, "must not wait for the full sleep");
});

test("gitRun: never prompts for credentials (GIT_TERMINAL_PROMPT=0) and never leaks URL credentials in stderr", () => {
  const { dir } = tmpRepo();
  const secret = "SuperSecretTok3n99";
  const r = G.gitRun(["ls-remote", `https://alice:${secret}@127.0.0.1:1/x.git`], { cwd: dir, timeoutMs: 20_000 });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, false);
  assert.ok(!r.stderr.includes(secret), r.stderr);
});

test("gitRun: stderr redaction catches tokens even if git echoes them", () => {
  const { dir } = tmpRepo();
  // A bogus subcommand makes git echo our argument back in its error message.
  const token = "ghp_" + "a".repeat(30);
  const r = G.gitRun([`not-a-command-${token}`], { cwd: dir });
  assert.equal(r.ok, false);
  assert.ok(!r.stderr.includes(token), r.stderr);
  assert.match(r.stderr, /REDACTED/);
});

test("gitRun: runs without a shell — metacharacters in arguments are inert", () => {
  const { dir } = tmpRepo();
  const marker = path.join(dir, "pwned");
  G.gitRun(["log", `--format=$(touch ${marker})`, "; touch " + marker], { cwd: dir });
  assert.equal(fs.existsSync(marker), false);
});
