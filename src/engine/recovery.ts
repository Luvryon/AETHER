// Recovery: what happens when a run dies, and how a verified-then-applied patch is taken back WITHOUT touching anything the
// developer did themselves. Rules: only AETHER-owned temp worktrees are ever removed; the developer's tree is never discarded.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { gitRun } from "../lib/git";
import { sha256 } from "./approval";

export interface OwnerRecord { pid: number; runId: string; repo: string; worktree: string; startedAt: string }
const OWNER = "owner.json";
const PREFIX = "aether-wt-";
export const writeOwner = (tmp: string, rec: OwnerRecord): void => fs.writeFileSync(path.join(tmp, OWNER), JSON.stringify(rec), { mode: 0o600 });
const readOwner = (tmp: string): OwnerRecord | null => { try { const j = JSON.parse(fs.readFileSync(path.join(tmp, OWNER), "utf-8")) as OwnerRecord; return typeof j.pid === "number" && typeof j.repo === "string" ? j : null; } catch { return null; } };
export const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
const real = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export interface SandboxInfo { tmp: string; worktree: string | null; owner: OwnerRecord | null; orphan: boolean; reason: string }
/** AETHER sandboxes belonging to this repository: registered git worktrees plus stray temp directories that carry an owner record. */
export function listSandboxes(repoRoot: string, tmpRoot: string = os.tmpdir()): SandboxInfo[] {
  const repo = real(repoRoot); const out = new Map<string, SandboxInfo>();
  const consider = (tmpIn: string, worktree: string | null): void => {
    const tmp = path.resolve(tmpIn); // git prints forward slashes, readdir uses separators: normalise or the same sandbox counts twice on Windows
    if (!path.basename(tmp).startsWith(PREFIX) || out.has(tmp)) return;
    const owner = readOwner(tmp);
    if (owner && real(owner.repo) !== repo) return; // another repository's sandbox
    const dead = owner ? !pidAlive(owner.pid) : true;
    out.set(tmp, { tmp, worktree, owner, orphan: dead, reason: owner ? (dead ? `owner process ${owner.pid} is gone` : `owner process ${owner.pid} is running`) : "no owner record (created by an older version or interrupted before it was written)" });
  };
  const wl = gitRun(["worktree", "list", "--porcelain"], { cwd: repo, readOnly: true });
  if (wl.ok) for (const line of wl.stdout.split("\n")) if (line.startsWith("worktree ")) { const wt = line.slice(9).trim(); if (path.basename(wt) === "work") consider(path.dirname(wt), wt); }
  try { for (const e of fs.readdirSync(tmpRoot)) if (e.startsWith(PREFIX)) consider(path.join(tmpRoot, e), null); } catch { /* unreadable tmp */ }
  // A temp dir with no owner record that is not a registered worktree of THIS repo cannot be attributed to it: leave it alone.
  return [...out.values()].filter((i) => i.worktree !== null || i.owner !== null);
}

export interface CleanResult { removed: string[]; kept: { tmp: string; reason: string }[]; pruned: boolean }
/** Removes orphaned AETHER sandboxes (dead owner). Never touches the developer's working tree; `dryRun` only reports. */
export function cleanOrphans(repoRoot: string, o: { dryRun?: boolean; tmpRoot?: string } = {}): CleanResult {
  const res: CleanResult = { removed: [], kept: [], pruned: false }; const tmpRoot = real(o.tmpRoot ?? os.tmpdir());
  for (const s of listSandboxes(repoRoot, o.tmpRoot)) {
    if (!s.orphan) { res.kept.push({ tmp: s.tmp, reason: s.reason }); continue; }
    const t = real(s.tmp);
    // Guard: only a directory directly inside the temp root, named like ours.
    if (path.dirname(t) !== tmpRoot || !path.basename(t).startsWith(PREFIX)) { res.kept.push({ tmp: s.tmp, reason: "not an AETHER temp directory" }); continue; }
    if (o.dryRun) { res.removed.push(s.tmp); continue; }
    if (s.worktree) { try { fs.unlinkSync(path.join(s.worktree, "node_modules")); } catch { /* none */ } gitRun(["worktree", "remove", "--force", s.worktree], { cwd: repoRoot }); }
    try { fs.rmSync(t, { recursive: true, force: true }); res.removed.push(s.tmp); } catch (e) { res.kept.push({ tmp: s.tmp, reason: `could not remove: ${e instanceof Error ? e.message : String(e)}` }); }
  }
  if (!o.dryRun) { gitRun(["worktree", "prune"], { cwd: repoRoot }); res.pruned = true; }
  return res;
}

const runsDir = (root: string): string => path.join(root, ".aether", "runs");
interface RunLike { runId: string; status: string; statusReason: string; finishedAt: string; pid?: number; apply: { state: string; detail?: string; approvalId?: string; after?: Record<string, string | null> }; [k: string]: unknown }
/** Runs that never wrote a finish time and whose process is gone were interrupted. A verified run keeps its verdict (its patch is still valid). */
export function markInterruptedRuns(root: string, active: ReadonlySet<string> = new Set()): string[] {
  const fixed: string[] = [];
  let files: string[] = []; try { files = fs.readdirSync(runsDir(root)).filter((f) => f.endsWith(".json")); } catch { return fixed; }
  for (const f of files) {
    const file = path.join(runsDir(root), f); let r: RunLike; try { r = JSON.parse(fs.readFileSync(file, "utf-8")) as RunLike; } catch { continue; }
    if (r.finishedAt || active.has(r.runId) || (typeof r.pid === "number" && pidAlive(r.pid))) continue;
    if (r.status === "verified") { r.apply = { ...r.apply, detail: `the approval was lost when the process ended; review the patch and run: aether apply ${r.runId}` }; }
    else { r.status = "error"; r.statusReason = "interrupted: the process ended before the run finished"; }
    r.finishedAt = new Date().toISOString();
    try { fs.writeFileSync(file, JSON.stringify(r, null, 2), { mode: 0o600 }); fixed.push(r.runId); } catch { /* best effort */ }
  }
  return fixed;
}

export interface RevertResult { ok: boolean; files: string[]; conflicts: string[]; error?: string }
export const fileDigest = (abs: string): string | null => { try { return sha256(fs.readFileSync(abs)); } catch { return null; } };
/**
 * Reverses a patch AETHER applied, but only if every file it touched still holds exactly what AETHER wrote (`after` digests).
 * If the developer changed any of them since, NOTHING is touched and the files are listed. The CALLER must hold an approval.
 */
export function revertApplied(root: string, patch: string, after: Record<string, string | null>): RevertResult {
  const files = Object.keys(after);
  if (!files.length) return { ok: false, files: [], conflicts: [], error: "No record of what was applied: refusing to guess. Use git to inspect and revert." };
  const conflicts = files.filter((f) => fileDigest(path.join(root, f)) !== after[f]);
  if (conflicts.length) return { ok: false, files, conflicts, error: `Refusing to revert: ${conflicts.join(", ")} changed since AETHER applied the patch. Your changes are untouched.` };
  const check = gitRun(["apply", "-R", "--check", "--binary", "-"], { cwd: root, input: patch });
  if (!check.ok) return { ok: false, files, conflicts: [], error: `The patch cannot be reversed cleanly: ${check.stderr}` };
  const r = gitRun(["apply", "-R", "--binary", "-"], { cwd: root, input: patch });
  return r.ok ? { ok: true, files, conflicts: [] } : { ok: false, files, conflicts: [], error: r.stderr };
}
