import { getStatus, type GitStatus } from "./status";
import type { Repo } from "./repo";

export type BranchMode = "create" | "switch" | "create-switch";
export interface BranchPlan {
  mode: BranchMode; name: string; exists: boolean; current: string | null; noop: boolean;
  remoteTrackingExists: boolean; collisions: string[]; dirty: { staged: number; unstaged: number; untracked: number };
  willCarryChanges: boolean; warnings: string[]; blocked?: string; argv: string[];
}

export function validateBranchName(repo: Repo, name: unknown): string | null {
  if (typeof name !== "string" || !name.trim()) return "Branch name is empty.";
  if (name.length > 200) return "Branch name is too long.";
  if (name.startsWith("-")) return "Branch name cannot start with '-'.";
  if (name === "@" || name.includes("@{") || /[\s\0\\]/.test(name)) return "Branch name contains whitespace, '\\' or '@{'.";
  const r = repo.g.run(["check-ref-format", "--branch", name]);
  return r.ok ? null : `"${name}" is not a valid git branch name (no '..', '~', '^', ':', '?', '*', '[', trailing '/' or '.lock').`;
}

export function planBranch(repo: Repo, o: { name: string; mode: BranchMode }, st: GitStatus = getStatus(repo)): BranchPlan {
  const { name, mode } = o;
  const plan: BranchPlan = { mode, name, exists: false, current: st.branch, noop: false, remoteTrackingExists: false, collisions: [], dirty: { staged: st.staged.length, unstaged: st.unstaged.length, untracked: st.untracked.length }, willCarryChanges: false, warnings: [], argv: [] };
  const bad = validateBranchName(repo, name);
  if (bad) return { ...plan, blocked: bad };
  plan.exists = repo.g.run(["show-ref", "--verify", "--quiet", `refs/heads/${name}`]).ok;
  const remotes = st.remotes.map((r) => r.name);
  plan.remoteTrackingExists = remotes.some((r) => repo.g.run(["show-ref", "--verify", "--quiet", `refs/remotes/${r}/${name}`]).ok);
  if (st.conflicts.length) return { ...plan, blocked: `Unresolved merge conflicts: ${st.conflicts.join(", ")}.` };
  if (st.inProgress) return { ...plan, blocked: `A ${st.inProgress} is in progress. Finish or abort it first.` };

  if (mode === "create") {
    if (plan.exists) return { ...plan, blocked: `Branch "${name}" already exists.` };
    if (st.unborn) return { ...plan, blocked: "The repository has no commits yet; use --create-and-switch to name the first branch." };
    plan.argv = ["branch", name]; return plan;
  }
  if (mode === "create-switch") {
    if (plan.exists) return { ...plan, blocked: `Branch "${name}" already exists. Use --switch to move to it.` };
    plan.willCarryChanges = st.hasUncommitted; plan.argv = ["switch", "-c", name];
    if (st.hasUncommitted) plan.warnings.push("Your uncommitted changes will come with you to the new branch (nothing is discarded).");
    return plan;
  }
  // switch
  if (st.branch === name) return { ...plan, noop: true, warnings: [`Already on "${name}".`], argv: [] };
  if (!plan.exists && !plan.remoteTrackingExists) return { ...plan, blocked: `Branch "${name}" does not exist locally or on a remote. Use --create-and-switch to create it.` };
  if (!plan.exists) plan.warnings.push(`"${name}" exists only on a remote; a local tracking branch will be created.`);
  if (st.hasUncommitted && !st.unborn) {
    const target = plan.exists ? name : remotes.map((r) => `${r}/${name}`).find((r) => repo.g.run(["show-ref", "--verify", "--quiet", `refs/remotes/${r}`]).ok) ?? name;
    const differing = new Set((repo.g.read(["diff", "--name-only", "-z", "--no-ext-diff", "HEAD", target]) ?? "").split("\0").filter(Boolean));
    const targetFiles = new Set((repo.g.read(["ls-tree", "-r", "--name-only", "-z", target]) ?? "").split("\0").filter(Boolean));
    const dirty = new Set([...st.staged.map((e) => e.path), ...st.unstaged.map((e) => e.path)]);
    plan.collisions = [...dirty].filter((p) => differing.has(p)).concat(st.untracked.filter((p) => targetFiles.has(p)));
    if (plan.collisions.length) return { ...plan, blocked: `Switching would overwrite your uncommitted changes in: ${plan.collisions.join(", ")}. Commit them first (aether oath commit) — AETHER never discards work.` };
    plan.willCarryChanges = true; plan.warnings.push("Your uncommitted changes do not conflict and will come with you.");
  }
  plan.argv = ["switch", name];
  return plan;
}

export interface BranchResult { ok: boolean; branch: string | null; error?: string }
export function executeBranch(repo: Repo, plan: BranchPlan): BranchResult {
  if (plan.blocked) return { ok: false, branch: plan.current, error: plan.blocked };
  if (plan.noop) return { ok: true, branch: plan.current };
  const r = repo.g.run(plan.argv);
  repo.audit.append("oath.branch", { mode: plan.mode, name: plan.name, ok: r.ok, carried: plan.willCarryChanges });
  if (r.ok) return { ok: true, branch: plan.mode === "create" ? plan.current : plan.name };
  const overwrite = /would be overwritten|Please commit your changes or stash/i.test(r.stderr);
  return { ok: false, branch: plan.current, error: overwrite ? "git refused: your uncommitted changes would be overwritten. Commit them first — AETHER never forces a switch." : r.stderr };
}
