// "Open loops": things you started and have not finished. Read-only and offline. Shared by `coffin`, `resurrect` and the dashboard.
import { readOnlyRepo } from "./git/repo";
import { getStatus } from "./git/status";
import { listRuns, loadRun } from "./runner";

export interface OpenLoops { lines: string[]; branch: string | null; unpushed: number | null; staged: number; unstaged: number; pendingRuns: { runId: string; request: string }[] }

export function openLoops(cwd: string): OpenLoops {
  const out: OpenLoops = { lines: [], branch: null, unpushed: null, staged: 0, unstaged: 0, pendingRuns: [] };
  const repo = readOnlyRepo(cwd);
  if (!repo) return out;
  const st = getStatus(repo);
  out.branch = st.branch; out.staged = st.staged.length; out.unstaged = st.unstaged.length + st.untracked.length;
  if (st.conflicts.length) out.lines.push(`${st.conflicts.length} file(s) with unresolved conflicts: ${st.conflicts.slice(0, 3).join(", ")}`);
  if (st.inProgress) out.lines.push(`a ${st.inProgress} is in progress — finish or abort it`);
  if (st.staged.length) out.lines.push(`${st.staged.length} staged file(s) not committed yet — aether oath commit`);
  if (st.upstream && st.ahead) { out.unpushed = st.ahead; out.lines.push(`${st.ahead} commit(s) on ${st.branch} not pushed to ${st.upstream} — aether oath push`); }
  else if (!st.upstream && st.branch && st.head && st.remotes.length) {
    const n = Number((repo.g.read(["rev-list", "--count", "HEAD", "--not", "--remotes"]) ?? "").trim());
    if (Number.isFinite(n) && n > 0) { out.unpushed = n; out.lines.push(`branch ${st.branch} has ${n} commit(s) that exist on no remote — aether oath push`); }
  }
  if (st.behind) out.lines.push(`${st.branch} is ${st.behind} commit(s) behind ${st.upstream} — pull before you push`);
  for (const r of listRuns(repo.root).slice(0, 10)) {
    const rep = loadRun(repo.root, r.runId);
    if (rep?.status === "verified" && rep.patchFile && ["pending", "n/a", "not_requested", "declined"].includes(rep.apply.state)) out.pendingRuns.push({ runId: rep.runId, request: rep.request });
  }
  for (const p of out.pendingRuns.slice(0, 3)) out.lines.push(`verified run ${p.runId} is waiting to be applied (“${p.request.slice(0, 50)}”) — aether apply ${p.runId}`);
  return out;
}
