import type { Provider } from "../provider";
import type { ApprovalGateway } from "../approval";
import { validateCommit } from "../../core/oath";
import type { Prompter } from "./prompter";
import { getStatus, describeStatus } from "./status";
import { reviewStaged } from "./stage";
import { stageInteractive } from "./interactive";
import { planBranch, executeBranch } from "./branch";
import { analyzeStaged, planCommit, executeCommit, renderCommitPreview, loadOathConfig } from "./commit";
import { planPush, executePush, renderPushPreview, pushBinding } from "./push";
import type { Repo } from "./repo";
import type { ShipReport, ShipStep, StepStatus } from "./ship";

export interface Out { heading(s: string): void; info(s: string): void; ok(s: string): void; warn(s: string): void; fail(s: string): void; code(s: string): void }
export interface GuidedDeps { provider: Provider; gateway: ApprovalGateway; prompter: Prompter; out: Out; strict?: boolean }
const SKIP = "skip";

/** The 11-step guided workflow. Every step can be skipped; nothing privileged happens without the gateway. */
export async function guided(repo: Repo, d: GuidedDeps): Promise<ShipReport> {
  const { prompter: p, out } = d; const flat = { ...repo, cwdRel: "" } as Repo;
  const steps: ShipStep[] = []; let commitSha: string | undefined; let pushed = false;
  const rec = (name: string, status: StepStatus, detail: string): void => { steps.push({ name, status, detail }); };
  const strict = d.strict ?? loadOathConfig(repo.root).conventional;
  repo.audit.append("oath.guided.start", {});

  // 1 ─ inspect
  out.heading("1/11  Inspect the working tree");
  let st = getStatus(flat);
  describeStatus(st).forEach((l) => out.info(l));
  out.info(`${st.staged.length} staged · ${st.unstaged.length} unstaged · ${st.untracked.length} untracked · ${st.deleted.length} deleted`);
  if (st.conflicts.length || st.inProgress) { out.fail("Resolve the conflict / in-progress operation first; OATH will not touch it."); rec("inspect", "blocked", "conflicts or operation in progress"); return { ok: false, steps, stoppedAt: "inspect", pushed, pendingApprovals: [] }; }
  rec("inspect", "done", `${st.branch ?? "detached"}`);

  // 2 ─ stage
  out.heading("2/11  Select files to stage");
  const so = await stageInteractive(repo, p, out);
  rec("stage", so.status, so.detail);

  // 3 ─ review staged diff
  out.heading("3/11  Review the staged diff");
  const rv = reviewStaged(flat);
  if (!rv.files.length) { out.info("Nothing is staged."); rec("review", "skipped", "nothing staged"); }
  else {
    out.code(rv.stat); rv.diff.split("\n").slice(0, 60).forEach((l) => out.code(l)); if (rv.diff.split("\n").length > 60) out.info("… diff truncated for display");
    rv.secretFindings.forEach((s) => out.warn(`secret finding in ${s.path}: ${s.line}`));
    if (!(await p.confirm("Continue with these staged changes?", true))) { rec("review", "blocked", "user stopped"); return { ok: false, steps, stoppedAt: "review", pushed, pendingApprovals: [] }; }
    rec("review", "done", `${rv.files.length} file(s)`);
  }

  // 4 ─ branch
  out.heading("4/11  Select or create a branch");
  st = getStatus(flat);
  const onProtected = !!st.branch && ["main", "master"].includes(st.branch);
  if (onProtected) out.warn(`You are on "${st.branch}". Committing straight to it is usually not what you want.`);
  const bchoice = await p.select("Branch", [
    { label: `Stay on ${st.branch ?? "current HEAD"}`, value: "stay" }, { label: "Create and switch to a new branch", value: "create" },
    { label: "Switch to an existing branch", value: "switch" }, { label: "Skip this step", value: SKIP }]);
  if (bchoice === "create" || bchoice === "switch") {
    const name = (await p.input(bchoice === "create" ? "New branch name" : "Branch to switch to")).trim();
    const bp = planBranch(flat, { name, mode: bchoice === "create" ? "create-switch" : "switch" }, st);
    bp.warnings.forEach((w) => out.warn(w));
    if (bp.blocked) { out.fail(bp.blocked); rec("branch", "blocked", bp.blocked); }
    else { const r = executeBranch(flat, bp); if (r.ok) { out.ok(`On ${r.branch}`); rec("branch", "done", String(r.branch)); } else { out.fail(r.error ?? "failed"); rec("branch", "blocked", r.error ?? ""); } }
  } else rec("branch", "skipped", bchoice === SKIP ? "user skipped" : "stayed");

  // 5/6 ─ message + validation
  out.heading("5/11  Generate and edit the commit message");
  let wantCommit = getStatus(flat).staged.length > 0;
  let message = ""; let force = false;
  if (!wantCommit) { out.info("Nothing staged — skipping the commit steps."); rec("commit", "skipped", "nothing staged"); }
  else {
    const an = await analyzeStaged(flat, d.provider, strict);
    if (d.provider.available() && !an.aiUsed) out.warn(`AI suggestions unavailable${an.aiError ? ` (${an.aiError})` : ""} — using local suggestions.`);
    const pick = await p.select("Commit message", [...an.suggestions.map((s) => ({ label: `${s.message}  (${s.source})`, value: s.message })), { label: "Write my own", value: "__own" }, { label: "Skip committing", value: SKIP }]);
    if (pick === SKIP) { wantCommit = false; rec("commit", "skipped", "user skipped"); }
    else {
      message = pick === "__own" ? await p.input("Message") : await p.input(`Edit message (Enter keeps "${pick}")`, pick);
      out.heading("6/11  Validate the commit");
      for (;;) {
        const v = validateCommit(message, strict);
        if (v.passed) { out.ok("The spirits accept this oath."); break; }
        out.fail(`Rejected: ${v.reason}`);
        const next = await p.select("What now?", [{ label: "Edit the message", value: "edit" }, { label: "Force it (adds a Cursed-By trailer)", value: "force" }, { label: "Skip committing", value: SKIP }]);
        if (next === "edit") message = await p.input("Message", message); else if (next === "force") { force = true; break; } else { wantCommit = false; rec("commit", "skipped", "user skipped"); break; }
      }
    }
  }

  // 7 ─ commit
  out.heading("7/11  Commit");
  if (wantCommit) {
    const cp = planCommit(flat, { message, strict, force });
    if (cp.blocked) { out.fail(cp.blocked); rec("commit", "blocked", cp.blocked); return { ok: false, steps, stoppedAt: "commit", pushed, pendingApprovals: [] }; }
    out.code(renderCommitPreview(cp));
    const req = await d.gateway.request({ kind: "git.commit", summary: `commit "${cp.message}"`, class: "approve", risk: "medium", reasons: ["creates a commit"], target: `${cp.files.length} staged file(s) on ${cp.branch ?? "detached HEAD"}`, binding: cp.stateHash, preview: renderCommitPreview(cp) });
    if (req.status === "approved") {
      const r = executeCommit(flat, cp, "git.commit:" + req.id);
      if (r.ok) { commitSha = r.sha; out.ok(`Committed ${r.sha}`); rec("commit", "done", `${r.sha}`); } else { out.fail(r.explanation ?? r.error ?? "commit failed"); rec("commit", "blocked", r.explanation ?? ""); return { ok: false, steps, stoppedAt: "commit", pushed, pendingApprovals: [] }; }
    } else { out.warn("Commit not approved."); rec("commit", req.status === "pending" ? "pending_approval" : "denied", req.status); return { ok: false, steps, stoppedAt: "commit", pushed, pendingApprovals: req.status === "pending" ? [req] : [] }; }
  }

  // 8 ─ remote, 9 ─ target branch
  out.heading("8/11  Select a remote");
  st = getStatus(flat);
  if (!st.remotes.length) { out.warn("No remote configured (git remote add origin <url>). Nothing to push."); rec("push", "skipped", "no remote"); return { ok: true, steps, commit: commitSha, pushed, pendingApprovals: [] }; }
  const remote = await p.select("Remote", [...st.remotes.map((r) => ({ label: `${r.name}  ${r.url}`, value: r.name })), { label: "Skip pushing", value: SKIP }]);
  if (remote === SKIP) { rec("push", "skipped", "user skipped"); return { ok: true, steps, commit: commitSha, pushed, pendingApprovals: [] }; }
  out.heading("9/11  Select the target branch");
  const branch = (await p.input("Branch to push (same name on the remote)", st.branch ?? "")).trim();

  // 10 ─ summary, 11 ─ confirm + push
  out.heading("10/11  Push summary");
  const pp = planPush(flat, { remote, branch });
  if (pp.blocked) { out.fail(pp.blocked); rec("push", pp.blockedKind === "up_to_date" ? "skipped" : "blocked", pp.blocked); return { ok: pp.blockedKind === "up_to_date", steps, commit: commitSha, stoppedAt: pp.blockedKind === "up_to_date" ? undefined : "push", pushed, pendingApprovals: [] }; }
  out.code(renderPushPreview(pp));
  out.heading("11/11  Confirm and push");
  const preq = await d.gateway.request({ kind: "git.push", summary: `push ${pp.branch} to ${pp.remote}`, class: "approve", risk: "high", reasons: ["publishes commits to a remote", `remote ${pp.remote}`, `branch ${pp.branch}`], target: `${pp.branch} → ${pp.remote}`, binding: pushBinding(pp), preview: renderPushPreview(pp) });
  if (preq.status !== "approved") { out.warn("Push not approved."); rec("push", preq.status === "pending" ? "pending_approval" : "denied", preq.status); return { ok: false, steps, commit: commitSha, stoppedAt: "push", pushed, pendingApprovals: preq.status === "pending" ? [preq] : [] }; }
  const pr = executePush(flat, pp, "git.push:" + preq.id);
  if (!pr.ok) { out.fail(pr.error?.message ?? "push failed"); rec("push", "blocked", pr.error?.message ?? ""); return { ok: false, steps, commit: commitSha, stoppedAt: "push", pushed, pendingApprovals: [] }; }
  pushed = true; out.ok(`Pushed ${pp.branch} → ${pp.remote}`); rec("push", "done", `${pp.branch} → ${pp.remote}`);
  repo.audit.append("oath.guided.end", { commit: commitSha, remote: pp.remote, branch: pp.branch });
  return { ok: true, steps, commit: commitSha, pushed, pendingApprovals: [] };
}
