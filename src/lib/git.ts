import { execFileSync, spawnSync } from "child_process";
import { redactSecrets } from "../core/redact";
import { parseStatusZ } from "../core/gitparse";

/**
 * Runs git WITHOUT a shell (execFileSync + argv array) so user-controlled
 * strings can never be interpreted as shell syntax.
 */
export function git(args: string[], cwd: string = process.cwd()): string | null {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    }).replace(/\s+$/, "");
  } catch {
    return null;
  }
}

/**
 * Environment for git subprocesses. Git runs user hooks (commit-msg, pre-push…) and credential helpers; they get a normal
 * environment MINUS credentials git never needs (model-provider keys, cloud keys, AETHER_*). GIT_*, SSH_*, GH_/GITHUB_/GITLAB_TOKEN
 * stay (credential helpers use them). Opt back in per name with AETHER_GIT_ENV_PASSTHROUGH=NAME1,NAME2.
 */
const KEEP = /^(GIT_|SSH_|GH_TOKEN$|GITHUB_TOKEN$|GITLAB_TOKEN$|GCM_|PATH$|HOME$)/;
const STRIP = /(API[_-]?KEY|SECRET|PASSWORD|PASSWD|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SESSION[_-]?TOKEN|CREDENTIAL)|^(AETHER_|NEBIUS_|OPENAI_|ANTHROPIC_|AWS_|AZURE_|GOOGLE_|GCP_|STRIPE_|NPM_TOKEN|PYPI_|DOCKER_)/i;
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const pass = new Set((env.AETHER_GIT_ENV_PASSTHROUGH ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (pass.has(k) || KEEP.test(k) || !STRIP.test(k)) out[k] = v;
  return out;
}

export interface GitResult {
  ok: boolean;
  /** Process exit code; null when the process could not start or was killed (timeout). */
  code: number | null;
  /** Exact stdout (NOT trimmed, NOT redacted: callers decide; redact before anything goes to a model). */
  stdout: string;
  /** stderr with secrets/URL credentials redacted: safe to print and to log. */
  stderr: string;
  timedOut: boolean;
}

/**
 * Structured git runner for workflows that must know WHY something failed (OATH, the sandbox).
 * No shell (argv array), no interactive prompts (a credential prompt would hang an agent), English messages
 * (so failures can be classified), optional locks off for read-only calls, and a hard timeout.
 */
export function gitRun(args: string[], opts: { cwd?: string; timeoutMs?: number; input?: string; readOnly?: boolean; env?: Record<string, string> } = {}): GitResult {
  const r = spawnSync("git", args, {
    cwd: opts.cwd ?? process.cwd(),
    encoding: "utf-8",
    input: opts.input ?? "",
    timeout: opts.timeoutMs ?? 60_000,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...gitEnv(),
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
      LC_ALL: "C",
      ...(opts.readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
      ...(opts.env ?? {}),
    },
  });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return {
    ok: r.status === 0 && !r.error,
    code: r.status,
    stdout: r.stdout ?? "",
    stderr: redactSecrets(`${r.stderr ?? ""}${r.error && !timedOut ? r.error.message : ""}`).trim(),
    timedOut,
  };
}

export function isRepo(cwd?: string): boolean {
  return git(["rev-parse", "--is-inside-work-tree"], cwd) === "true";
}

export function repoRoot(cwd?: string): string | null {
  return git(["rev-parse", "--show-toplevel"], cwd);
}

export interface ChangedFile {
  status: string; // M, A, D, R, ??
  file: string;
  label: string;
  line?: number; // first changed line (best-effort "where you stopped")
}

const LABELS: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "unmerged",
  "??": "untracked",
};

export function changedFiles(cwd?: string): ChangedFile[] {
  // -z: machine-readable, so names with spaces, quotes or non-ASCII characters are exact (the human form escapes them).
  const r = gitRun(["status", "--porcelain=v1", "-z", "-uall"], { cwd, readOnly: true });
  if (!r.ok) return [];
  return parseStatusZ(r.stdout)
    .map((e) => {
      const status = e.x === "?" ? "??" : e.x !== " " ? e.x : e.y;
      return { status, file: e.path, label: LABELS[status] ?? `changed (${status})` };
    })
    .filter((f) => !isAetherArtifact(f.file));
}

/** Files AETHER itself writes — never report them as "your work". */
export function isAetherArtifact(file: string): boolean {
  return file === "COFFIN.md" || file.startsWith(".aether/");
}

export function diffHead(cwd?: string): string {
  return git(["diff", "HEAD", "--", ".", ":(exclude)COFFIN.md", ":(exclude).aether"], cwd) ?? "";
}

/**
 * Maps file → line number of the first line actually added/changed (not the hunk
 * header or its context lines), parsed from a unified diff. Deletion-only changes
 * fall back to the line where the deletion happened.
 */
export function firstChangedLines(diff: string): Map<string, number> {
  const firstAdd = new Map<string, number>();
  const firstDel = new Map<string, number>();
  let current: string | null = null;
  let newLine = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) { current = null; inHunk = false; continue; }
    if (!inHunk && line.startsWith("+++ ")) { current = line.startsWith("+++ b/") ? line.slice(6) : null; continue; }
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { newLine = Number(h[1]); inHunk = true; continue; }
    if (!inHunk || !current) continue;
    if (line.startsWith("+")) { if (!firstAdd.has(current)) firstAdd.set(current, newLine); newLine++; }
    else if (line.startsWith("-")) { if (!firstDel.has(current)) firstDel.set(current, newLine); }
    else if (line.startsWith("\\")) { /* "\ No newline at end of file" */ }
    else newLine++;
  }
  const result = new Map<string, number>(firstAdd);
  firstDel.forEach((v, k) => { if (!result.has(k)) result.set(k, Math.max(1, v)); });
  return result;
}

/**
 * Non-destructive snapshot of tracked changes: `git stash create` builds a
 * commit object but leaves the working tree untouched; `stash store` makes
 * it reachable so git never garbage-collects it.
 */
export function snapshotStash(message: string, cwd?: string): string | null {
  const sha = git(["stash", "create", message], cwd);
  if (!sha) return null;
  git(["stash", "store", "-m", message, sha], cwd);
  return sha;
}

export function ensureLocalExclude(patterns: string[], cwd?: string): void {
  const p = git(["rev-parse", "--git-path", "info/exclude"], cwd);
  if (!p) return;
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const abs = path.isAbsolute(p) ? p : path.join(cwd ?? process.cwd(), p);
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const existing = fs.existsSync(abs) ? fs.readFileSync(abs, "utf-8") : "";
    const missing = patterns.filter((x) => !existing.split("\n").includes(x));
    if (missing.length) {
      fs.appendFileSync(abs, `${existing.endsWith("\n") || !existing ? "" : "\n"}${missing.join("\n")}\n`);
    }
  } catch {
    /* non-fatal */
  }
}
