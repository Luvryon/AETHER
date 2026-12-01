import * as fs from "fs";
import * as path from "path";
import { parseStatusZ, isConflict, isStaged, isUnstaged, isUntracked } from "../../core/gitparse";
import { stripUrlCredentials, hasUrlCredentials } from "../secrets";
import type { Repo } from "./repo";

export interface FileEntry { path: string; code: string; label: string; origPath?: string }
export interface RemoteInfo { name: string; url: string; hasCredentialsInUrl: boolean }
export interface GitStatus {
  root: string; branch: string | null; detached: boolean; head: string | null; unborn: boolean;
  upstream: string | null; upstreamRemote: string | null; ahead: number | null; behind: number | null;
  remotes: RemoteInfo[];
  staged: FileEntry[]; unstaged: FileEntry[]; untracked: string[]; deleted: string[]; conflicts: string[];
  clean: boolean; hasUncommitted: boolean; inProgress: "merge" | "rebase" | "cherry-pick" | "revert" | null;
}
const LABELS: Record<string, string> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", T: "type changed", U: "unmerged" };
const label = (c: string): string => LABELS[c] ?? `changed (${c})`;

export function getStatus(repo: Repo): GitStatus {
  const { g, root } = repo;
  const entries = parseStatusZ(g.read(["status", "--porcelain=v1", "-z", "-uall"]) ?? "");
  const conflicts = entries.filter(isConflict).map((e) => e.path);
  const rest = entries.filter((e) => !isConflict(e));
  const staged = rest.filter(isStaged).map((e) => ({ path: e.path, code: e.x, label: label(e.x), origPath: e.origPath }));
  const unstaged = rest.filter(isUnstaged).map((e) => ({ path: e.path, code: e.y, label: label(e.y) }));
  const untracked = rest.filter(isUntracked).map((e) => e.path);
  const deleted = [...new Set(rest.filter((e) => e.x === "D" || e.y === "D").map((e) => e.path))];

  const branch = (g.read(["symbolic-ref", "--short", "-q", "HEAD"]) ?? "").trim() || null;
  const headSha = (g.read(["rev-parse", "--verify", "-q", "HEAD"]) ?? "").trim() || null;
  let upstream: string | null = null; let upstreamRemote: string | null = null; let ahead: number | null = null; let behind: number | null = null;
  if (branch && headSha) {
    upstream = (g.read(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]) ?? "").trim() || null;
    if (upstream) {
      upstreamRemote = (g.read(["config", "--get", `branch.${branch}.remote`]) ?? "").trim() || null;
      const lr = (g.read(["rev-list", "--left-right", "--count", "@{u}...HEAD"]) ?? "").trim().split(/\s+/).map(Number);
      if (lr.length === 2 && lr.every(Number.isFinite)) { behind = lr[0]; ahead = lr[1]; }
    }
  }
  const remotes = new Map<string, RemoteInfo>();
  for (const line of (g.read(["remote", "-v"]) ?? "").split("\n")) {
    const m = line.match(/^(\S+)\t(.+?) \((fetch|push)\)$/);
    if (m && !remotes.has(m[1])) remotes.set(m[1], { name: m[1], url: stripUrlCredentials(m[2]), hasCredentialsInUrl: hasUrlCredentials(m[2]) });
  }
  const gp = (n: string): string => { const p = (g.read(["rev-parse", "--git-path", n]) ?? "").trim(); return path.resolve(root, p); };
  const inProgress = fs.existsSync(gp("MERGE_HEAD")) ? "merge" : fs.existsSync(gp("rebase-merge")) || fs.existsSync(gp("rebase-apply")) ? "rebase" : fs.existsSync(gp("CHERRY_PICK_HEAD")) ? "cherry-pick" : fs.existsSync(gp("REVERT_HEAD")) ? "revert" : null;
  const clean = !entries.length;
  return { root, branch, detached: !branch && !!headSha, head: headSha, unborn: !headSha, upstream, upstreamRemote, ahead, behind, remotes: [...remotes.values()], staged, unstaged, untracked, deleted, conflicts, clean, hasUncommitted: !clean, inProgress };
}

/** Human-readable summary lines (no colour; the CLI colours them). */
export function describeStatus(s: GitStatus): string[] {
  const out: string[] = [];
  out.push(s.detached ? `HEAD detached at ${s.head?.slice(0, 8)}` : s.unborn ? `On branch ${s.branch ?? "?"} (no commits yet)` : `On branch ${s.branch}`);
  if (s.upstream) out.push(`Tracking ${s.upstream}: ${s.ahead ?? 0} ahead, ${s.behind ?? 0} behind`);
  else if (s.branch) out.push("No upstream configured for this branch");
  out.push(s.remotes.length ? `Remotes: ${s.remotes.map((r) => `${r.name} (${r.url})`).join(", ")}` : "Remotes: none configured");
  if (s.inProgress) out.push(`A ${s.inProgress} is in progress — finish or abort it first`);
  if (s.conflicts.length) out.push(`Conflicts (${s.conflicts.length}): ${s.conflicts.join(", ")}`);
  if (s.clean) out.push("Working tree clean");
  return out;
}
