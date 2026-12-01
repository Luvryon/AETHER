import { validateCommit } from "../../core/oath";
import type { Provider } from "../provider";
import type { ApprovalGateway, ApprovalRequest } from "../approval";
import { getStatus } from "./status";
import { planAdd, executeAdd, reviewStaged } from "./stage";
import { planBranch, executeBranch } from "./branch";
import { analyzeStaged, planCommit, executeCommit, renderCommitPreview, loadOathConfig } from "./commit";
import { planPush, executePush, renderPushPreview, fetchRemote, pushBinding } from "./push";
import { argvDigest } from "../approval";
import type { Repo } from "./repo";

export interface ShipOptions {
  all?: boolean; files?: string[]; branch?: string; remote?: string; message?: string; setUpstream?: boolean;
  allowSensitive?: string[]; allowOversize?: boolean; allowSecrets?: boolean; strict?: boolean; force?: boolean;
  dryRun?: boolean; fetch?: boolean; noPush?: boolean;
}
export type StepStatus = "done" | "skipped" | "planned" | "blocked" | "pending_approval" | "denied";
export interface ShipStep { name: string; status: StepStatus; detail: string }
export interface ShipReport { ok: boolean; steps: ShipStep[]; stoppedAt?: string; commit?: string; pushed: boolean; pendingApprovals: ApprovalRequest[] }
export interface ShipDeps { provider: Provider; gateway: ApprovalGateway; log?: (s: string) => void }

/**
 * Non-interactive, explicit workflow: inspect → branch → stage → review → commit → push.
 * It never bypasses a safety check: blocked steps stop the run, and commit/push always go through the approval gateway
 * (`--yes` is the only way to pre-approve, and `deny`-class operations are never executable).
 */
export async function ship(repo: Repo, o: ShipOptions, deps: ShipDeps): Promise<ShipReport> {
  const steps: ShipStep[] = []; const pending: ApprovalRequest[] = [];
  const flat = { ...repo, cwdRel: "" } as Repo; // paths we derive from status are repo-root relative
  const done = (name: string, status: StepStatus, detail: string): ShipStep => { const s = { name, status, detail }; steps.push(s); deps.log?.(`${name}: ${status} — ${detail}`); return s; };
  const stop = (name: string, extra?: Partial<ShipReport>): ShipReport => ({ ok: false, steps, stoppedAt: name, pushed: false, pendingApprovals: pending, ...extra });
  const strict = o.strict ?? loadOathConfig(repo.root).conventional;
  repo.audit.append("oath.ship.start", { options: { ...o, message: o.message ? "(given)" : undefined } });

  // 1. inspect
  let st = getStatus(repo);
  if (st.conflicts.length) { done("inspect", "blocked", `unresolved conflicts: ${st.conflicts.join(", ")}`); return stop("inspect"); }
  if (st.inProgress) { done("inspect", "blocked", `a ${st.inProgress} is in progress`); return stop("inspect"); }
  if (st.detached && !o.branch) { done("inspect", "blocked", "HEAD is detached; pass --branch <name>"); return stop("inspect"); }
  done("inspect", "done", `${st.branch ?? "(detached)"}: ${st.staged.length} staged, ${st.unstaged.length} unstaged, ${st.untracked.length} untracked`);

  // 2. branch
  let target = st.branch;
  if (o.branch) {
    const exists = flat.g.run(["show-ref", "--verify", "--quiet", `refs/heads/${o.branch}`]).ok;
    const bp = planBranch(flat, { name: o.branch, mode: exists ? "switch" : "create-switch" }, st);
    if (bp.blocked) { done("branch", "blocked", bp.blocked); return stop("branch"); }
    if (bp.noop) done("branch", "skipped", `already on ${o.branch}`);
    else if (o.dryRun) done("branch", "planned", `git ${bp.argv.join(" ")}`);
    else { const r = executeBranch(flat, bp); if (!r.ok) { done("branch", "blocked", r.error ?? "failed"); return stop("branch"); } done("branch", "done", `now on ${o.branch}`); }
    target = o.branch;
  } else done("branch", "skipped", `staying on ${st.branch}`);

  // 3. stage
  const wantsStage = o.all || (o.files && o.files.length);
  let wouldStage: string[] = [];
  if (wantsStage) {
    const ap = planAdd(flat, o.all ? "all" : o.files!);
    if (ap.blocked) { if (st.staged.length && ap.blocked.startsWith("Nothing to stage")) done("stage", "skipped", "no unstaged matches; using what is already staged"); else { done("stage", "blocked", ap.blocked); return stop("stage"); } }
    else if (o.dryRun) { wouldStage = ap.files.map((f) => f.path); done("stage", ap.sensitive.length && !ap.sensitive.every((s) => o.allowSensitive?.includes(s.path)) ? "blocked" : "planned", `${ap.files.length} file(s)${ap.sensitive.length ? `; SENSITIVE: ${ap.sensitive.map((s) => s.path).join(", ")}` : ""}`); }
    else {
      const r = executeAdd(flat, ap, { allowSensitive: o.allowSensitive, allowOversize: o.allowOversize });
      if (!r.ok) { done("stage", "blocked", r.error ?? "failed"); return stop("stage"); }
      done("stage", "done", `${r.staged.length} file(s) staged${ap.warnings.length ? ` (${ap.warnings.join("; ")})` : ""}`);
    }
  } else if (st.staged.length) done("stage", "skipped", `using ${st.staged.length} already-staged file(s)`);
  else { done("stage", "blocked", "nothing staged: pass --all or --files <paths>"); return stop("stage"); }

  // 4. review
  if (o.dryRun) done("review", "planned", `${wouldStage.length || st.staged.length} file(s) would be reviewed`);
  else { const rv = reviewStaged(flat); done("review", "done", `${rv.files.length} file(s); ${rv.stat.split("\n").pop() ?? ""}${rv.secretFindings.length ? `; ${rv.secretFindings.length} secret finding(s)` : ""}`); }

  // 5. commit
  let message = o.message?.trim() ?? "";
  if (!message && !o.dryRun) { const a = await analyzeStaged(flat, deps.provider, strict); message = a.suggestions[0]?.message ?? ""; if (message) deps.log?.(`generated message (${a.suggestions[0].source}): ${message}`); }
  if (!message) { done("commit", o.dryRun ? "planned" : "blocked", o.dryRun ? "a message will be generated from the staged diff" : "no message and none could be generated"); if (!o.dryRun) return stop("commit"); }
  else if (o.dryRun) { const v = validateCommit(message, strict); done("commit", v.passed || o.force ? "planned" : "blocked", `"${message}"${v.passed ? "" : ` — rejected: ${v.reason}`}`); }
  else {
    const cp = planCommit(flat, { message, strict, force: o.force, allowSecrets: o.allowSecrets });
    if (cp.blocked) { done("commit", "blocked", cp.blocked); return stop("commit"); }
    const req = await deps.gateway.request({ kind: "git.commit", summary: `commit "${cp.message}"`, class: "approve", risk: "medium", reasons: ["creates a commit in your repository"], target: `${cp.files.length} staged file(s) on ${cp.branch ?? "detached HEAD"}`, binding: cp.stateHash, preview: renderCommitPreview(cp) });
    if (req.status !== "approved") { done("commit", req.status === "pending" ? "pending_approval" : "denied", `approval ${req.id} ${req.status}`); if (req.status === "pending") pending.push(req); return stop("commit"); }
    const cr = executeCommit(flat, cp, "git.commit:" + req.id);
    if (!cr.ok) { done("commit", "blocked", cr.explanation ?? cr.error ?? "failed"); return stop("commit"); }
    done("commit", "done", `${cr.sha} ${cp.message}`);
    var sha = cr.sha;
  }

  // 6. push
  if (o.noPush) { done("push", "skipped", "--no-push"); return { ok: true, steps, commit: sha!, pushed: false, pendingApprovals: pending }; }
  if (o.dryRun) { done("push", "planned", `push ${target ?? "current branch"} to ${o.remote ?? "the default remote"}${o.setUpstream === false ? "" : " (sets upstream if missing)"}`); return { ok: true, steps, pushed: false, pendingApprovals: pending }; }
  st = getStatus(flat);
  let pp = planPush(flat, { remote: o.remote, branch: target ?? undefined, setUpstream: o.setUpstream });
  if (o.fetch && pp.remote) {
    const fr = await deps.gateway.request({ kind: "git.fetch", summary: `fetch ${pp.remote}`, class: "approve", risk: "low", reasons: ["network read"], target: `remote ${pp.remote}`, binding: argvDigest(["fetch", pp.remote!]), preview: `git fetch ${pp.remote}` });
    if (fr.status === "approved") { const f = fetchRemote(flat, pp.remote, "git.fetch:" + fr.id); if (!f.ok) deps.log?.(`fetch failed: ${f.error}`); pp = planPush(flat, { remote: o.remote, branch: target ?? undefined, setUpstream: o.setUpstream }); }
  }
  if (pp.blocked) { done("push", pp.blockedKind === "up_to_date" ? "skipped" : "blocked", pp.blocked); return pp.blockedKind === "up_to_date" ? { ok: true, steps, commit: sha!, pushed: false, pendingApprovals: pending } : stop("push", { commit: sha! }); }
  const preq = await deps.gateway.request({ kind: "git.push", summary: `push ${pp.branch} to ${pp.remote}`, class: "approve", risk: "high", reasons: ["publishes commits to a remote repository", `remote ${pp.remote}`, `branch ${pp.branch}`], target: `${pp.branch} → ${pp.remote}`, binding: pushBinding(pp), preview: renderPushPreview(pp) });
  if (preq.status !== "approved") { done("push", preq.status === "pending" ? "pending_approval" : "denied", `approval ${preq.id} ${preq.status}`); if (preq.status === "pending") pending.push(preq); return stop("push", { commit: sha! }); }
  const pr = executePush(flat, pp, "git.push:" + preq.id);
  if (!pr.ok) { done("push", "blocked", pr.error?.message ?? "push failed"); return stop("push", { commit: sha! }); }
  done("push", "done", `${pp.branch} → ${pp.remote}`);
  repo.audit.append("oath.ship.end", { ok: true, commit: sha!, remote: pp.remote, branch: pp.branch });
  return { ok: true, steps, commit: sha!, pushed: true, pendingApprovals: pending };
}
