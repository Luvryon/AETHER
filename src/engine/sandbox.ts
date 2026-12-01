// Workspace isolation for autonomous edits: a detached git worktree outside the developer's tree, a realpath-confined
// filesystem API, an allowlisted command runner with a scrubbed environment, timeouts and output caps.
// HONEST SCOPE: workspace confinement by default. When `osJail` is "auto"/"require" AND the live probe in ./osjail passes on
// this host, commands additionally run in Linux namespaces (no network, no host PIDs, read-only filesystem except the
// workspace, hidden real HOME, no capabilities). That is real but partial: not a container/VM (see osjail.ts and isolation().notes).
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { spawn, spawnSync } from "child_process";
import { gitRun } from "../lib/git";
import { redactSecrets } from "../core/redact";
import { classifyCommand, argEscapesRoot, type Decision } from "./policy";
import { isSecretPath, secretPathReason } from "./secrets";
import { hasGitComponent, isAetherInternal } from "./protected";
import { authorize, permissionsForCommand, Grants } from "./permissions";
import { consumeApproval, argvDigest, ApprovalError, sha256 as sha256Hex } from "./approval";
import { writeOwner, fileDigest } from "./recovery";
import type { AuditLog } from "./audit";
import { probeJail, jailArgv, homeToHide, type JailMode, type JailStatus } from "./osjail";

export class SandboxError extends Error { constructor(readonly code: string, message: string) { super(message); } }
export interface ExecResult { argv: string[]; code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean; durationMs: number; decision: Decision }
export interface JailReport { mode: JailMode; active: boolean; networkIsolated: boolean; pidIsolated: boolean; fsWriteProtected: boolean; homeHidden: boolean; capsDropped: boolean; loopback: boolean; reason?: string }
export interface Isolation { level: "workspace" | "workspace+os-jail"; jail: JailReport; worktree: boolean; confinedFs: boolean; commandAllowlist: boolean; scrubbedEnv: boolean; timeouts: boolean; rlimits: boolean; osBoundary: boolean; sharedNodeModules: boolean; notes: string[] }

const MAX_FILE = 1_000_000;
/** A command may print at most this many times its output cap before it is killed (an output flood is a denial of service on the host). */
const FLOOD_FACTOR = 20;
const inside = (root: string, p: string): boolean => p === root || p.startsWith(root + path.sep);
const git = (cwd: string, args: string[], input?: string) => gitRun(["-c", "core.fsmonitor=false", ...args], { cwd, input, timeoutMs: 120_000 });
const EXCL = [":(exclude)node_modules"];
let prlimit: boolean | undefined;
const hasPrlimit = (): boolean => (prlimit ??= process.platform === "linux" && spawnSync("prlimit", ["--version"], { stdio: "ignore" }).status === 0);

export class Sandbox {
  private constructor(readonly repoRoot: string, readonly root: string, private realRoot: string, private base: string, readonly baseSha: string, readonly runId: string, private tmp: string, private sharedNm: boolean, private audit?: AuditLog, private jailMode: JailMode = "off", private jail: JailStatus | null = null) {}

  static create(repoRoot: string, o: { runId: string; base?: string; includeWorkingChanges?: boolean; shareNodeModules?: boolean; tmpRoot?: string; audit?: AuditLog; osJail?: JailMode; /** Operator pre-authorizations (default: AETHER_PREAUTH). */ grants?: Grants }): Sandbox {
    const mode: JailMode = o.osJail ?? "off";
    const jail = mode === "off" ? null : probeJail();
    if (mode === "require" && !jail?.available) throw new SandboxError("jail_unavailable", `An OS jail was required but is not available here: ${jail?.reason ?? "unknown"}.`);
    const top = gitRun(["rev-parse", "--show-toplevel"], { cwd: repoRoot, readOnly: true });
    if (!top.ok) throw new SandboxError("not_a_repo", "The workspace is not a git repository: the sandbox needs git worktrees.");
    const repo = fs.realpathSync(top.stdout.trim());
    const sha = gitRun(["rev-parse", "--verify", `${o.base ?? "HEAD"}^{commit}`], { cwd: repo, readOnly: true });
    if (!sha.ok) throw new SandboxError("no_commits", "The repository has no commits yet; make one first.");
    const tmp = fs.mkdtempSync(path.join(o.tmpRoot ?? os.tmpdir(), "aether-wt-"));
    const work = path.join(tmp, "work"); fs.mkdirSync(path.join(tmp, "home"));
    const add = git(repo, ["worktree", "add", "--detach", work, sha.stdout.trim()]);
    if (!add.ok) { fs.rmSync(tmp, { recursive: true, force: true }); throw new SandboxError("worktree_failed", `git worktree add failed: ${add.stderr}`); }
    const real = fs.realpathSync(work);
    let shared = false;
    const nm = path.join(repo, "node_modules");
    if (o.shareNodeModules !== false && fs.existsSync(nm)) { fs.symlinkSync(fs.realpathSync(nm), path.join(work, "node_modules"), "dir"); shared = true; }
    const sb = new Sandbox(repo, work, real, o.base ?? "HEAD", sha.stdout.trim(), o.runId, tmp, shared, o.audit, mode, jail);
    sb.grantsOverride = o.grants;
    try { writeOwner(tmp, { pid: process.pid, runId: o.runId, repo, worktree: work, startedAt: new Date().toISOString() }); } catch { /* recovery metadata is best effort */ }
    if (o.includeWorkingChanges) sb.importWorkingChanges();
    o.audit?.append("sandbox.created", { worktree: work, base: sb.baseSha, includeWorkingChanges: !!o.includeWorkingChanges, sharedNodeModules: shared, osJail: { mode, active: !!jail?.available, reason: jail?.reason } });
    return sb;
  }

  /** Opt-in: copy the developer's uncommitted tracked changes and non-secret untracked files INTO the worktree. The original is only read. */
  private importWorkingChanges(): void {
    const d = gitRun(["diff", "HEAD", "--binary", "--no-ext-diff"], { cwd: this.repoRoot, readOnly: true });
    if (d.ok && d.stdout.trim()) git(this.root, ["apply", "--binary", "-"], d.stdout);
    const u = gitRun(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: this.repoRoot, readOnly: true });
    for (const rel of u.stdout.split("\0").filter(Boolean).slice(0, 200)) {
      if (isSecretPath(rel) || rel.split("/")[0] === "node_modules") continue;
      try {
        const src = path.join(this.repoRoot, rel);
        // lstat, not stat: an untracked symlink must never be followed (it could point at ~/.ssh or /etc and its target would be copied INTO the sandbox).
        const lst = fs.lstatSync(src);
        if (!lst.isFile() || lst.size > MAX_FILE || hasGitComponent(rel)) continue;
        const dst = this.resolve(rel, true); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst);
      } catch { /* skip unreadable */ }
    }
  }

  /** Set from `create`; otherwise the process environment decides (AETHER_PREAUTH), read at call time. */
  grantsOverride?: Grants;
  private get grants(): Grants { return this.grantsOverride ?? Grants.fromEnv(); }
  private get jailActive(): boolean { return this.jailMode !== "off" && !!this.jail?.available; }
  isolation(): Isolation {
    const active = this.jailActive; const c = this.jail?.checks ?? {};
    const jail: JailReport = { mode: this.jailMode, active, networkIsolated: active && !!c.net_isolated, pidIsolated: active && !!c.pid_isolated, fsWriteProtected: active && !!c.fs_readonly_outside, homeHidden: active && !!c.home_hidden, capsDropped: active && !!c.caps_dropped, loopback: active && !!this.jail?.loopback, ...(this.jailMode !== "off" && !active ? { reason: this.jail?.reason } : {}) };
    return {
      level: active ? "workspace+os-jail" : "workspace", jail, worktree: true, confinedFs: true, commandAllowlist: true, scrubbedEnv: true, timeouts: true, rlimits: hasPrlimit(), osBoundary: active, sharedNodeModules: this.sharedNm,
      notes: [
        "Edits happen in a detached git worktree outside your working tree; your files change only through an approved, previewed apply.",
        "Commands run from an allowlist with a scrubbed environment (no API keys, tokens or your HOME), a timeout and an output cap.",
        ...(active ? [
          "OS jail ACTIVE (verified by a live probe on this host): commands run in new user/mount/PID/network namespaces with no capabilities. No network, no host processes, filesystem read-only except the workspace and its scratch HOME, your real HOME hidden.",
          "The OS jail is NOT a container or VM: files outside your HOME (e.g. /etc) stay readable, a kernel vulnerability could escape it, CPU/memory are only bounded by prlimit, and `git` commands run outside it (policy-validated) because they must update worktree metadata.",
          ...(jail.loopback ? [] : ["Loopback networking is down inside the jail (python3 is needed to bring it up): tests that open local sockets will fail."]),
        ] : [
          this.jailMode === "off" ? "This is NOT an OS-level sandbox: a test command runs repository code with your user's privileges. Do not run untrusted repositories without an external boundary (container/VM)." : `This is NOT an OS-level sandbox: the OS jail was requested (${this.jailMode}) but is unavailable here (${this.jail?.reason ?? "unknown"}), so commands run with your user's privileges. Do not run untrusted repositories without an external boundary (container/VM).`,
          ...(this.sharedNm ? ["node_modules is shared with your project via a symlink so tests can run; a test command could write through it."] : []),
        ]),
        "git worktree metadata is stored under your repository's .git/worktrees and removed on cleanup.",
      ],
    };
  }

  // ── confined filesystem ──────────────────────────────────────────────────
  resolve(rel: unknown, forWrite = false): string {
    if (typeof rel !== "string" || !rel || rel.includes("\0") || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith("\\\\")) throw new SandboxError("path_invalid", "Path must be a non-empty relative path inside the workspace.");
    const abs = path.resolve(this.root, rel);
    if (!inside(this.root, abs) || abs === this.root) throw new SandboxError("path_escape", `Path escapes the workspace: ${rel}`);
    const relNorm = path.relative(this.root, abs).split(path.sep).join("/");
    if (hasGitComponent(relNorm)) throw new SandboxError("path_forbidden", ".git is not accessible (at any depth).");
    if (isAetherInternal(relNorm)) throw new SandboxError("path_forbidden", ".aether is AETHER's own state and is not accessible to agents.");
    if (isSecretPath(rel)) throw new SandboxError("secret_path", `Refusing ${forWrite ? "to write" : "to read"} a secret-class file (${secretPathReason(rel)}).`);
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      if (forWrite) throw new SandboxError("symlink_write", "Writing through a symlink is not allowed.");
      let real: string; try { real = fs.realpathSync(abs); } catch { throw new SandboxError("path_escape", "Dangling symlink."); }
      if (!inside(this.realRoot, real)) throw new SandboxError("path_escape", `Symlink points outside the workspace: ${rel}`);
    }
    let probe = abs;
    while (!fs.existsSync(probe) && !fs.lstatSync(probe, { throwIfNoEntry: false })) { const up = path.dirname(probe); if (up === probe) break; probe = up; }
    let realProbe: string; try { realProbe = fs.realpathSync(probe); } catch { throw new SandboxError("path_escape", "Unresolvable path."); }
    if (!inside(this.realRoot, realProbe)) throw new SandboxError("path_escape", `Path resolves outside the workspace: ${rel}`);
    return abs;
  }
  exists(rel: string): boolean { try { return fs.existsSync(this.resolve(rel)); } catch { return false; } }
  readFile(rel: string): string {
    const abs = this.resolve(rel);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new SandboxError("not_a_file", `${rel} is not a file.`);
    if (st.size > MAX_FILE) throw new SandboxError("too_large", `${rel} is larger than ${MAX_FILE} bytes.`);
    return fs.readFileSync(abs, "utf-8");
  }
  writeFile(rel: string, content: string): void {
    if (typeof content !== "string" || Buffer.byteLength(content) > MAX_FILE) throw new SandboxError("too_large", "Content must be a string under 1 MB.");
    const abs = this.resolve(rel, true);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    this.resolve(rel, true); // re-check after mkdir (a created ancestor can not be a symlink, but be explicit)
    fs.writeFileSync(abs, content);
    this.audit?.append("fs.write", { path: rel, bytes: Buffer.byteLength(content) });
  }
  deleteFile(rel: string): void {
    const abs = this.resolve(rel, true);
    if (!fs.lstatSync(abs).isFile()) throw new SandboxError("not_a_file", `${rel} is not a file.`);
    fs.unlinkSync(abs); this.audit?.append("fs.delete", { path: rel });
  }
  list(rel = "."): string[] {
    const abs = rel === "." ? this.root : this.resolve(rel);
    return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.name !== ".git" && e.name !== "node_modules").map((e) => e.name + (e.isDirectory() ? "/" : "")).sort();
  }

  // ── command runner ───────────────────────────────────────────────────────
  private env(): Record<string, string> {
    const keep = ["PATH", "LANG", "LC_ALL", "TERM", "TZ", "SYSTEMROOT", "COMSPEC"];
    const e: Record<string, string> = {};
    for (const k of keep) if (process.env[k]) e[k] = process.env[k] as string;
    const home = path.join(this.tmp, "home");
    return { ...e, HOME: home, USERPROFILE: home, TMPDIR: home, NODE_ENV: "test", CI: "1", npm_config_cache: path.join(home, ".npm"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" };
  }
  async exec(argv: string[], o: { timeoutMs?: number; maxOutput?: number; /** An approval token ("exec:<id>") from the gateway, bound to exactly this argv. */ approved?: string; actor?: string } = {}): Promise<ExecResult> {
    const decision = classifyCommand(argv);
    if (decision.class === "deny") { this.audit?.append("exec.denied", { argv, reason: decision.reason }); throw new SandboxError("command_denied", `Command refused: ${decision.reason}`); }
    const jailed0 = this.jailActive && argv[0].toLowerCase() !== "git";
    const verdict = authorize({ actor: o.actor ?? "sandbox", tool: "exec", permissions: permissionsForCommand(argv), scope: "sandbox", target: argv.join(" "), jailActive: jailed0 }, { grants: this.grants, audit: this.audit });
    if (verdict.decision === "deny") { this.audit?.append("exec.denied", { argv, reason: verdict.reasons.join("; ") }); throw new SandboxError("command_denied", `Command refused: ${verdict.reasons.join("; ")}`); }
    if (decision.class === "approve" || verdict.decision === "approve") {
      const why = [decision.class === "approve" ? decision.reason : "", ...(verdict.decision === "approve" ? verdict.reasons : [])].filter(Boolean).join("; ");
      if (!o.approved) { this.audit?.append("exec.needs_approval", { argv, reason: why }); throw new SandboxError("needs_approval", `Command needs approval: ${why}`); }
      // The approval must be a real, settled one for THIS exact command. A boolean or someone else's approval is refused.
      try { consumeApproval(o.approved, { kinds: ["exec"], binding: argvDigest(argv) }); }
      catch (e) { this.audit?.append("exec.approval_invalid", { argv, code: e instanceof ApprovalError ? e.code : "error" }); throw new SandboxError("approval_invalid", `Approval rejected: ${e instanceof ApprovalError ? e.message : "invalid"}`); }
    }
    if (argv.slice(1).some(argEscapesRoot)) throw new SandboxError("path_escape", "A command argument points outside the workspace.");
    const hard = hardenArgv(argv); if (hard.length !== argv.length) this.audit?.append("exec.hardened", { argv, ran: hard });
    argv = hard;
    const timeoutMs = o.timeoutMs ?? 120_000; const cap = o.maxOutput ?? 512 * 1024;
    const limits = hasPrlimit() ? ["prlimit", `--cpu=${Math.ceil(timeoutMs / 1000) + 5}`, `--fsize=${256 * 1024 * 1024}`, "--core=0", "--nofile=4096", "--"] : []; // core=0: a crashing process must not write its memory (which may hold secrets) to disk
    const jailed = this.jailActive && argv[0].toLowerCase() !== "git"; // git must update .git/worktrees metadata: it is policy-validated and runs outside the jail
    const home = path.join(this.tmp, "home"); fs.mkdirSync(home, { recursive: true });
    const full = jailed ? jailArgv({ worktree: this.realRoot, home: fs.realpathSync(home), hide: homeToHide(this.realRoot, home) }, [...limits, ...argv]) : [...limits, ...argv];
    const [bin, ...args] = full;
    const t0 = Date.now();
    this.audit?.append("exec.start", { argv, class: decision.class, timeoutMs, rlimits: limits.length > 0, osJail: jailed });
    const env = this.env();
    // Windows: bare program names like `npm` are .cmd shims that Node refuses to spawn directly (CVE-2024-27980).
    const launched = process.platform === "win32" ? windowsLaunch(bin, args, env) : { bin, args, note: "" };
    if (launched.note) this.audit?.append("exec.win32_launch", { argv, ran: [launched.bin, ...launched.args], note: launched.note });
    return new Promise<ExecResult>((resolve) => {
      const child = spawn(launched.bin, launched.args, { cwd: this.root, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], ...(launched.verbatim ? { windowsVerbatimArguments: true } : {}) });
      let out = ""; let err = ""; let truncated = false; let timedOut = false; let done = false; let seen = 0; let flooded = false;
      const add = (cur: string, d: Buffer): string => { seen += d.length; if (seen > cap * FLOOD_FACTOR && !flooded) { flooded = true; truncated = true; kill(); } if (cur.length + d.length > cap) { truncated = true; return (cur + d.toString("utf-8")).slice(0, cap); } return cur + d.toString("utf-8"); };
      child.stdout.on("data", (d: Buffer) => { out = add(out, d); });
      child.stderr.on("data", (d: Buffer) => { err = add(err, d); });
      const kill = (): void => { try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* gone */ } };
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
      const finish = (code: number | null, extra = ""): void => {
        if (done) return; done = true; clearTimeout(timer);
        const r: ExecResult = { argv, code, stdout: redactSecrets(out), stderr: redactSecrets(err + extra + (flooded ? `\n[AETHER: output flood — the process printed more than ${FLOOD_FACTOR}x the output cap and was killed]` : "")), timedOut, truncated, durationMs: Date.now() - t0, decision };
        this.audit?.append("exec.end", { argv, code, timedOut, truncated, durationMs: r.durationMs });
        resolve(r);
      };
      child.on("error", (e) => finish(null, e.message));
      child.on("close", (code) => finish(code));
    });
  }

  // ── results ──────────────────────────────────────────────────────────────
  private stage(): void { git(this.root, ["add", "-A", "--", ".", ...EXCL]); }
  changedFiles(): { path: string; status: string }[] {
    this.stage();
    const r = git(this.root, ["diff", "--cached", "--name-status", "-z", "--no-ext-diff", this.baseSha, "--", ".", ...EXCL]);
    const parts = r.stdout.split("\0").filter(Boolean); const out: { path: string; status: string }[] = [];
    for (let i = 0; i < parts.length; i += 2) out.push({ status: parts[i][0], path: parts[i + 1] });
    return out;
  }
  patch(): string { this.stage(); return git(this.root, ["diff", "--cached", "--binary", "--no-ext-diff", this.baseSha, "--", ".", ...EXCL]).stdout; }
  stat(): string { this.stage(); return git(this.root, ["diff", "--cached", "--stat", "--no-ext-diff", this.baseSha, "--", ".", ...EXCL]).stdout; }

  destroy(): void {
    try { fs.unlinkSync(path.join(this.root, "node_modules")); } catch { /* none */ }
    git(this.repoRoot, ["worktree", "remove", "--force", this.root]);
    fs.rmSync(this.tmp, { recursive: true, force: true });
    git(this.repoRoot, ["worktree", "prune"]);
    this.audit?.append("sandbox.destroyed", { runId: this.runId });
  }
}

/** Dependency installation never runs lifecycle scripts (preinstall/postinstall are arbitrary code from the dependency). Applied after approval, before execution. */
export function hardenArgv(argv: string[]): string[] {
  const name = String(argv[0] ?? "").toLowerCase().replace(/\.(exe|cmd|bat)$/, ""); const sub = argv[1] ?? "";
  if (["npm", "pnpm", "yarn"].includes(name) && ["install", "i", "add", "ci", "update", "up", "upgrade"].includes(sub) && !argv.includes("--ignore-scripts")) return [...argv, "--ignore-scripts"];
  return argv;
}

// ── Windows launch (win32 only) ──────────────────────────────────────────────
// `npm`, `npx` … are .cmd shims; spawning them directly throws EINVAL since the CVE-2024-27980 fix, so they must go through
// cmd.exe. Real executables (.exe, node.exe, git.exe) are resolved on PATH and spawned unchanged.
/** Finds `name` in PATH, honouring PATHEXT; returns the absolute path or null. */
function whichOnPath(name: string, env: Record<string, string>): string | null {
  const pathVar = env.PATH ?? env.Path ?? "";
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  for (const dir of pathVar.split(";").filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* keep looking */ }
    }
    const bare = path.join(dir, name);
    try { if (fs.statSync(bare).isFile()) return bare; } catch { /* keep looking */ }
  }
  return null;
}
const CMD_TOKEN = /^[A-Za-z0-9_.:\/\\=@+,-]+$/;
/** Wraps a `.cmd`/`.bat` shim (npm, npx …) through cmd.exe. Node refuses to spawn .cmd directly (CVE-2024-27980). */
function windowsLaunch(bin: string, args: string[], env: Record<string, string>): { bin: string; args: string[]; note: string; verbatim?: boolean } {
  if (bin.includes("/") || bin.includes("\\")) return { bin, args, note: "" }; // already a path (policy denies these anyway)
  if (/\.(exe|com)$/i.test(bin)) return { bin, args, note: "" };
  const resolved = whichOnPath(bin, env);
  if (resolved && /\.(exe|com)$/i.test(resolved)) return { bin: resolved, args, note: `resolved to ${resolved}` };
  const cmd = env.COMSPEC ?? "cmd.exe";
  // cmd.exe re-parses the whole line: a space, quote or metacharacter in a token would change what runs. Refuse instead.
  const tokens = [bin, ...args];
  if (!tokens.every((t) => CMD_TOKEN.test(t))) return { bin: cmd, args: ["/d", "/c", "exit /b 127"], note: `refused: unsafe token in ${JSON.stringify(tokens)}`, verbatim: true };
  const line = tokens.join(" ");
  return { bin: cmd, args: ["/d", "/c", line], note: `via cmd.exe: ${line}`, verbatim: true };
}

/** Digest of everything a developer could consider "their work": proves the original tree was not modified. */
export function fingerprint(repoRoot: string): string {
  const h = crypto.createHash("sha256");
  const g = (a: string[]): string => gitRun(a, { cwd: repoRoot, readOnly: true }).stdout;
  h.update(g(["status", "--porcelain=v1", "-z", "-uall"])); h.update(g(["diff", "HEAD", "--binary", "--no-ext-diff"]));
  for (const rel of g(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean).sort()) { try { h.update(rel); h.update(fs.readFileSync(path.join(repoRoot, rel))); } catch { /* skip */ } }
  return h.digest("hex");
}

export interface ApplyResult { ok: boolean; files: string[]; error?: string; /** sha256 of each file after the apply (null = deleted). */ after?: Record<string, string | null> }
/** Applies a patch to the developer's tree. The CALLER must have obtained approval. Refuses to overlap uncommitted changes. */
export function applyPatchToTree(repoRoot: string, patch: string, o: { approval?: string } = {}): ApplyResult {
  const files = [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((m) => m[2]);
  if (!files.length) return { ok: false, files, error: "The patch is empty." };
  // Nothing reaches the developer's tree without a settled approval bound to THESE bytes.
  try { consumeApproval(o.approval, { kinds: ["apply.patch"], binding: sha256Hex(patch) }); } catch (e) { return { ok: false, files, error: `Approval rejected: ${e instanceof ApprovalError ? e.message : "invalid"}` }; }
  const dirty = new Set(gitRun(["status", "--porcelain=v1", "-z", "-uall"], { cwd: repoRoot, readOnly: true }).stdout.split("\0").filter((r) => r.length > 3).map((r) => r.slice(3)));
  const overlap = files.filter((f) => dirty.has(f));
  if (overlap.length) return { ok: false, files, error: `Refusing to apply: you have uncommitted changes in ${overlap.join(", ")}. Commit or stash them first.` };
  const check = gitRun(["apply", "--check", "--binary", "-"], { cwd: repoRoot, input: patch });
  if (!check.ok) return { ok: false, files, error: `The patch does not apply cleanly: ${check.stderr}` };
  const r = gitRun(["apply", "--binary", "-"], { cwd: repoRoot, input: patch });
  if (!r.ok) return { ok: false, files, error: r.stderr };
  const after: Record<string, string | null> = {}; for (const f of files) after[f] = fileDigest(path.join(repoRoot, f));
  return { ok: true, files, after };
}
