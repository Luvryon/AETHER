// Interactive staging (`oath add --interactive`) and the REAL readline prompter driven through a pseudo-terminal.
// Temp repos only. The PTY tests are skipped (not faked) when python3's pty module is unavailable.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { openRepo } = require("../dist/engine/git/repo.js");
const { stageInteractive } = require("../dist/engine/git/interactive.js");
const { ScriptedPrompter } = require("../dist/engine/git/prompter.js");

const CLI = path.join(__dirname, "..", "dist", "index.js");
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aether-int-"));
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
const write = (d, f, c = "x\n") => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); };
function repoWith(files) {
  const dir = tmp(); git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "t@t.t"); git(dir, "config", "user.name", "t");
  write(dir, "README.md", "# hi\n"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "chore: initial commit for the tests");
  for (const [f, c] of Object.entries(files)) write(dir, f, c);
  return dir;
}
const staged = (dir) => git(dir, "diff", "--cached", "--name-only").stdout.trim().split("\n").filter(Boolean).sort();
const sink = () => { const lines = []; const f = (k) => (s) => lines.push(`${k}: ${s}`); return { lines, out: { heading: f("h"), info: f("i"), ok: f("ok"), warn: f("w"), fail: f("f"), code: f("c") } }; };
const FILES = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n", ".env": "API_KEY=sk-live-abcdefghijklmnop1234567890\n" };

// ───────────── engine (scripted prompter) ─────────────
test("stageInteractive: only the chosen files are staged; secret-class files are unchecked by default", async () => {
  const dir = repoWith(FILES); const repo = openRepo(dir); const s = sink();
  const r = await stageInteractive(repo, new ScriptedPrompter(["Choose files", "default"]), s.out);
  assert.equal(r.status, "done");
  assert.deepEqual(staged(dir), ["a.ts", "b.ts"]);
});

test("stageInteractive: choosing a secret file still needs a per-file confirmation, and 'no' keeps it out", async () => {
  const dir = repoWith(FILES); const repo = openRepo(dir);
  const r = await stageInteractive(repo, new ScriptedPrompter(["Choose files", "all", false]), sink().out);
  assert.equal(r.status, "done"); assert.deepEqual(staged(dir), ["a.ts", "b.ts"]);
  const dir2 = repoWith(FILES);
  await stageInteractive(openRepo(dir2), new ScriptedPrompter(["Choose files", "all", true]), sink().out);
  assert.deepEqual(staged(dir2), [".env", "a.ts", "b.ts"]); // informed, explicit approval is honoured
});

test("stageInteractive: skip and empty selection change nothing; nothing-to-stage is reported, not an error", async () => {
  const dir = repoWith(FILES);
  assert.equal((await stageInteractive(openRepo(dir), new ScriptedPrompter(["Skip"]), sink().out)).status, "skipped");
  assert.equal((await stageInteractive(openRepo(dir), new ScriptedPrompter(["Choose files", []]), sink().out)).status, "skipped");
  assert.deepEqual(staged(dir), []);
  const clean = repoWith({});
  assert.equal((await stageInteractive(openRepo(clean), new ScriptedPrompter([]), sink().out)).status, "skipped");
});

test("stageInteractive: a repo-subdirectory cwd still stages the right (root-relative) files", async () => {
  const dir = repoWith({ "src/x.ts": "export {};\n", "top.ts": "export {};\n" });
  const repo = openRepo(path.join(dir, "src"));
  await stageInteractive(repo, new ScriptedPrompter(["Choose files", "all"]), sink().out);
  assert.deepEqual(staged(dir), ["src/x.ts", "top.ts"]);
});

// ───────────── CLI argument handling (no terminal) ─────────────
const cli = (dir, args) => { const r = spawnSync(process.execPath, [CLI, "oath", ...args], { cwd: dir, encoding: "utf-8", input: "", env: { ...process.env, NEBIUS_API_KEY: "" } }); return { code: r.status, out: strip(r.stdout + r.stderr) }; };

test("add --interactive without a terminal fails cleanly and stages nothing", () => {
  const dir = repoWith(FILES); const r = cli(dir, ["add", "-i"]);
  assert.equal(r.code, 1); assert.match(r.out, /needs a terminal/); assert.deepEqual(staged(dir), []);
});

test("add --interactive refuses to be combined with paths or --all", () => {
  const dir = repoWith(FILES);
  for (const extra of [["a.ts"], ["--all"], ["--dry-run"], ["--allow-sensitive", ".env"]]) {
    const r = cli(dir, ["add", "-i", ...extra]); assert.equal(r.code, 1, extra.join(" ")); assert.match(r.out, /do not combine/); }
  assert.deepEqual(staged(dir), []);
});

// ───────────── the real prompter in a real pseudo-terminal ─────────────
const havePty = spawnSync("python3", ["-c", "import pty,select,os"]).status === 0;
function drive(dir, script, args) {
  const r = spawnSync("python3", [path.join(__dirname, "helpers", "pty_drive.py"), dir, JSON.stringify(script), "--", process.execPath, CLI, ...args], { encoding: "utf-8", timeout: 60000 });
  assert.equal(r.status, 0, r.stderr); const j = JSON.parse(r.stdout.trim().split("\n").pop()); return { ...j, output: strip(j.output) };
}
const ptyOpts = { skip: havePty ? false : "python3 pty module not available" };

test("PTY: `oath add -i` with the real readline prompter stages the defaults and never the .env", ptyOpts, () => {
  const dir = repoWith(FILES);
  const r = drive(dir, [["What should be staged?", "1"], ["Enter = defaults", ""]], ["oath", "add", "-i"]);
  assert.equal(r.timeout, false, r.output); assert.equal(r.code, 0, r.output);
  assert.deepEqual(staged(dir), ["a.ts", "b.ts"]); assert.match(r.output, /Staged 2 file/);
});

test("PTY: selecting the .env by number still asks, and answering n keeps it out of the index", ptyOpts, () => {
  const dir = repoWith(FILES);
  const r = drive(dir, [["What should be staged?", "1"], ["Enter = defaults", "all"], ["Stage .env anyway?", "n"]], ["oath", "add", "-i"]);
  assert.equal(r.code, 0, r.output); assert.match(r.output, /leak a secret/); assert.deepEqual(staged(dir), ["a.ts", "b.ts"]);
});

test("PTY control: answering y to the .env confirmation DOES stage it (so the 'n' test above is not passing vacuously)", ptyOpts, () => {
  const dir = repoWith(FILES);
  const r = drive(dir, [["What should be staged?", "1"], ["Enter = defaults", "all"], ["Stage .env anyway?", "y"]], ["oath", "add", "-i"]);
  assert.equal(r.code, 0, r.output); assert.deepEqual(staged(dir), [".env", "a.ts", "b.ts"]);
});

test("PTY: closing the terminal (Ctrl-D) mid-flow never stages anything", ptyOpts, () => {
  const dir = repoWith(FILES);
  const r = drive(dir, [["What should be staged?", null]], ["oath", "add", "-i"]);
  assert.equal(r.timeout, false, r.output); assert.deepEqual(staged(dir), []);
});

test("PTY: the guided `aether oath` flow ends safely when the terminal closes at the first question: no stage, no commit, no push", ptyOpts, () => {
  const dir = repoWith(FILES); const head = git(dir, "rev-parse", "HEAD").stdout;
  const r = drive(dir, [["What should be staged?", null]], ["oath"]);
  assert.equal(r.timeout, false, r.output);
  assert.deepEqual(staged(dir), []); assert.equal(git(dir, "rev-parse", "HEAD").stdout, head);
  assert.match(r.output, /GUIDED WORKFLOW/);
});
