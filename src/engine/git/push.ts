import { redactSecrets } from "../../core/redact";
import { sha256, argvDigest } from "../approval";
import { hasUrlCredentials, stripUrlCredentials } from "../secrets";
import { getStatus } from "./status";
import { validateBranchName } from "./branch";
import type { Repo } from "./repo";

export type PushBlock = "no_remote" | "remote_missing" | "needs_remote" | "branch_missing" | "detached" | "invalid_branch" | "diverged" | "behind" | "up_to_date" | "conflicts" | "in_progress" | "ambiguous_ref";
export interface PushPlan {
  remote: string | null; remoteUrl: string | null; branch: string | null; upstream: string | null;
  setUpstream: boolean; createsRemoteBranch: boolean; commits: { sha: string; subject: string }[]; ahead: number | null; behind: number | null;
  stale: boolean; /** Commit the branch pointed at when the plan was made: the approval is bound to it. */ tip: string | null; warnings: string[]; blocked?: string; blockedKind?: PushBlock; remotesAvailable: string[]; argv: string[];
}
export interface PushOptions { remote?: string; branch?: string; setUpstream?: boolean }

export function planPush(repo: Repo, o: PushOptions = {}): PushPlan {
  const { g } = repo; const st = getStatus(repo);
  const plan: PushPlan = { remote: null, remoteUrl: null, branch: null, upstream: null, setUpstream: false, createsRemoteBranch: false, commits: [], ahead: null, behind: null, stale: false, tip: null, warnings: [], remotesAvailable: st.remotes.map((r) => r.name), argv: [] };
  const block = (kind: PushBlock, msg: string): PushPlan => ({ ...plan, blocked: msg, blockedKind: kind });
  if (st.conflicts.length) return block("conflicts", `Unresolved merge conflicts: ${st.conflicts.join(", ")}.`);
  if (st.inProgress) return block("in_progress", `A ${st.inProgress} is in progress. Finish or abort it first.`);
  const branch = o.branch ?? st.branch;
  if (!branch) return block("detached", "HEAD is detached: name the branch to push (aether oath push <remote> <branch>).");
  const bad = validateBranchName(repo, branch);
  if (bad) return block("invalid_branch", bad);
  if (!g.run(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok) return block("branch_missing", `Branch "${branch}" does not exist locally${st.unborn ? " (the repository has no commits yet)" : ""}.`);
  if (g.run(["show-ref", "--verify", "--quiet", `refs/tags/${branch}`]).ok) return block("ambiguous_ref", `"${branch}" is also a tag name; rename one to avoid an ambiguous push.`);
  plan.branch = branch;
  plan.tip = (g.read(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]) ?? "").trim() || null;

  let remote = o.remote ?? null;
  if (!st.remotes.length) return block("no_remote", "No remote is configured. Add one yourself: git remote add origin <url>");
  if (remote) { if (!st.remotes.some((r) => r.name === remote)) return block("remote_missing", `Remote "${remote}" is not configured (available: ${plan.remotesAvailable.join(", ")}).`); }
  else {
    const configured = (g.read(["config", "--get", `branch.${branch}.remote`]) ?? "").trim();
    remote = configured && st.remotes.some((r) => r.name === configured) ? configured : st.remotes.length === 1 ? st.remotes[0].name : st.remotes.some((r) => r.name === "origin") ? "origin" : null;
    if (!remote) return block("needs_remote", `Several remotes exist (${plan.remotesAvailable.join(", ")}); say which one: aether oath push <remote>.`);
  }
  plan.remote = remote;
  const info = st.remotes.find((r) => r.name === remote)!;
  plan.remoteUrl = info.url;
  if (info.hasCredentialsInUrl) plan.warnings.push("The remote URL embeds credentials. They are never printed, but prefer a credential helper or SSH key.");

  const up = (g.read(["rev-parse", "--abbrev-ref", `${branch}@{u}`]) ?? "").trim() || null;
  plan.upstream = up;
  plan.setUpstream = o.setUpstream ?? !up;
  if (up && !up.startsWith(`${remote}/`)) plan.warnings.push(`"${branch}" tracks ${up}, not ${remote}.`);

  const tracking = `refs/remotes/${remote}/${branch}`;
  const hasTracking = g.run(["show-ref", "--verify", "--quiet", tracking]).ok;
  const count = (range: string): number | null => { const n = Number((g.read(["rev-list", "--count", range]) ?? "").trim()); return Number.isFinite(n) ? n : null; };
  if (hasTracking) {
    plan.ahead = count(`${remote}/${branch}..${branch}`); plan.behind = count(`${branch}..${remote}/${branch}`);
    plan.stale = true; plan.warnings.push(`Ahead/behind is based on your last fetch of ${remote} (run with --fetch to refresh).`);
  } else { plan.createsRemoteBranch = true; plan.warnings.push(`"${branch}" does not exist on ${remote} (as far as the last fetch knows): this will create it.`); }
  // New branch: show only commits no ref of this remote already has (not the whole history).
  const logArgs = hasTracking ? [`${remote}/${branch}..${branch}`] : [branch, "--not", `--remotes=${remote}`];
  plan.commits = (g.read(["log", "-n", "20", "--format=%h%x09%s", ...logArgs]) ?? "").split("\n").filter(Boolean).map((l) => { const [sha, ...s] = l.split("\t"); return { sha, subject: s.join("\t") }; });
  if (hasTracking && plan.ahead && plan.behind) return { ...plan, blocked: `"${branch}" and ${remote}/${branch} have diverged (${plan.ahead} ahead, ${plan.behind} behind). Integrate the remote changes first (git pull --rebase), then push again. AETHER never force-pushes.`, blockedKind: "diverged" };
  if (hasTracking && plan.behind && !plan.ahead) return { ...plan, blocked: `You are ${plan.behind} commit(s) behind ${remote}/${branch} and have nothing to push. Pull first.`, blockedKind: "behind" };
  if (hasTracking && plan.ahead === 0) return { ...plan, blocked: `Nothing to push: ${branch} is up to date with ${remote}/${branch}.`, blockedKind: "up_to_date" };
  plan.argv = ["push", ...(plan.setUpstream ? ["-u"] : []), remote, branch];
  return plan;
}

/** What a push approval is bound to: the exact argv AND the commit the branch points at. A commit made after the preview changes the digest. */
export const pushBinding = (p: PushPlan): string => sha256([JSON.stringify(p.argv), p.tip ?? "", p.remote ?? "", p.branch ?? ""].join("\0"));

export function renderPushPreview(p: PushPlan): string {
  return [`git ${p.argv.join(" ")}`, `Remote: ${p.remote} (${p.remoteUrl})`, `Branch: ${p.branch}${p.setUpstream ? "  (sets upstream)" : ""}${p.createsRemoteBranch ? "  (new on remote)" : ""}`, `Commits to publish (${p.commits.length}):`, ...p.commits.slice(0, 20).map((c) => `  ${c.sha} ${c.subject}`), ...p.warnings.map((w) => `⚠ ${w}`)].join("\n");
}

export interface PushError { kind: "non_fast_forward" | "auth" | "remote_not_found" | "protected_branch" | "hook_declined" | "network" | "timeout" | "unknown"; message: string }
export function explainPushError(stderr: string, timedOut = false): PushError {
  const s = stderr;
  if (timedOut) return { kind: "timeout", message: "The push timed out. Check your network and the remote, then try again." };
  if (/non-fast-forward|fetch first|tip of your current branch is behind|\(already exists\)|rejected.*stale info/i.test(s)) return { kind: "non_fast_forward", message: "The remote has commits you do not have (non-fast-forward). Run git pull --rebase, resolve any conflicts, then push again. AETHER never force-pushes." };
  if (/GH006|protected branch|pre-receive hook declined|remote rejected.*protected/i.test(s)) return { kind: "protected_branch", message: "The remote refuses direct pushes to this branch (protected). Push a feature branch and open a pull request." };
  if (/hook declined|pre-push hook|hook.*rejected/i.test(s)) return { kind: "hook_declined", message: "A git hook rejected the push; read the hook's message above." };
  if (/Authentication failed|could not read Username|could not read Password|terminal prompts disabled|Permission denied \(publickey|Invalid username or password|403|401/i.test(s)) return { kind: "auth", message: "Authentication failed. AETHER never prompts for or stores credentials: configure a credential helper or SSH key (ssh -T git@host) and retry." };
  if (/repository .* not found|does not appear to be a git repository|not found|Could not read from remote repository/i.test(s)) return { kind: "remote_not_found", message: "The remote repository was not found or is not reachable. Check the remote URL (git remote -v) and your access." };
  if (/Could not resolve host|Connection (refused|timed out|reset)|unable to access|Network is unreachable|early EOF/i.test(s)) return { kind: "network", message: "Could not reach the remote. Check your network connection." };
  return { kind: "unknown", message: redactSecrets(s.split("\n").find((l) => l.trim()) ?? "git push failed") };
}

export interface PushResult { ok: boolean; output: string; error?: PushError }
/** `approvedKind` must come from a settled approval that named this remote and branch. */
export function executePush(repo: Repo, plan: PushPlan, approvedKind: string): PushResult {
  if (plan.blocked || !plan.argv.length) return { ok: false, output: "", error: { kind: "unknown", message: plan.blocked ?? "no push planned" } };
  const tipNow = (repo.g.read(["rev-parse", "--verify", `refs/heads/${plan.branch}^{commit}`]) ?? "").trim() || null;
  if (tipNow !== plan.tip) { repo.audit.append("oath.push.stale", { branch: plan.branch, planned: plan.tip, now: tipNow }); return { ok: false, output: "", error: { kind: "unknown", message: `${plan.branch} changed after the preview (it now points at a different commit). Nothing was pushed: review the new commits and ask again.` } }; }
  const r = repo.g.run(plan.argv, { approvedKind, binding: pushBinding(plan), timeoutMs: 120_000 });
  repo.audit.append("oath.push", { remote: plan.remote, remoteUrl: plan.remoteUrl && stripUrlCredentials(plan.remoteUrl), branch: plan.branch, setUpstream: plan.setUpstream, ok: r.ok, commits: plan.commits.length, stderr: r.ok ? undefined : r.stderr.slice(0, 400) });
  const output = redactSecrets(`${r.stdout}\n${r.stderr}`.trim());
  return r.ok ? { ok: true, output } : { ok: false, output, error: explainPushError(r.stderr, r.timedOut) };
}

/** Network read: refreshes remote-tracking refs so ahead/behind is accurate. Approve-class. */
export function fetchRemote(repo: Repo, remote: string, approvedKind: string): { ok: boolean; error?: string } {
  const r = repo.g.run(["fetch", remote], { approvedKind, binding: argvDigest(["fetch", remote]), timeoutMs: 120_000 });
  repo.audit.append("oath.fetch", { remote, ok: r.ok });
  return r.ok ? { ok: true } : { ok: false, error: explainPushError(r.stderr, r.timedOut).message };
}
export { hasUrlCredentials };
