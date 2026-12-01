// The autonomous engineering loop: Investigate → Plan → Execute → Test → Analyze → Correct → Verify → (approve) Apply → Report.
// Everything is recorded as facts; the report is generated from those facts, never from model prose.
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { gitRun, ensureLocalExclude } from "../lib/git";
import { redactSecrets } from "../core/redact";
import { AuditLog } from "./audit";
import { ApprovalGateway, argvDigest, sha256, consumeApproval, ApprovalError, type ApprovalRequest } from "./approval";
import { protectedFiles } from "./protected";
import { revertApplied } from "./recovery";
import { NoProvider, type Provider } from "./provider";
import { ProjectContext, type Hit } from "./context";
import { Sandbox, SandboxError, fingerprint, applyPatchToTree, type Isolation } from "./sandbox";
import type { JailMode } from "./osjail";

export const parseJailMode = (v: unknown): JailMode | null => (v === "auto" || v === "require" || v === "off" ? v : null);
import { classifyCommand } from "./policy";
import { loadMemory, recordRun, hintsFor } from "./memory";
import { ToolBox, investigate, makePlan, implement, runSuite, analyzeFailure, findRegressions, reviewDiff, type Plan, type Edit, type Finding, type RunEvent, type SuiteResult, type Role, type FailureAnalysis } from "./agents";

export type RunStatus = "verified" | "failed" | "unverified" | "needs_implementer" | "blocked" | "error";
export interface RunOptions {
  root: string; request: string; provider?: Provider; gateway?: ApprovalGateway; maxRepairs?: number; testCommands?: string[][]; edits?: Edit[];
  includeWorkingChanges?: boolean; /** OS jail: "auto" (default; used when the live probe passes), "require" (refuse to run without it), "off". Also AETHER_OS_JAIL. */ osJail?: JailMode; requestApply?: boolean; keepSandbox?: boolean; onEvent?: (e: RunEvent) => void; runId?: string; timeoutMs?: number;
}
export interface SuiteSummary { ok: boolean; noTests: boolean; passTotal: number; failTotal: number; commands: { command: string; code: number | null; timedOut: boolean; skipped?: string; class: string | null; durationMs: number }[] }
export interface Attempt { n: number; kind: "initial" | "repair"; source: string; edits: { path: string; action: string }[]; applied: string[]; rejected: { path: string; reason: string }[]; notes: string; suite: SuiteSummary | null; failureClass: string | null }
export interface RunReport {
  runId: string; request: string; status: RunStatus; statusReason: string; startedAt: string; finishedAt: string; durationMs: number;
  isolation: Isolation | null; provider: { id: string; used: boolean; errors: string[] };
  investigation: { summary: string; suspects: string[]; relevant: { rel: string; score: number; reasons: string[] }[]; usedAI: boolean } | null;
  plan: Plan | null; baseline: SuiteSummary | null; attempts: Attempt[]; final: SuiteSummary | null; regressions: string[]; findings: Finding[];
  filesChanged: { path: string; status: string }[]; diffStat: string; patchFile: string | null; patchBytes: number;
  apply: { state: "not_requested" | "pending" | "applied" | "declined" | "refused" | "reverted" | "n/a"; detail?: string; approvalId?: string; /** sha256 of every file as AETHER left it in your tree (null = deleted): lets `aether revert` prove you did not change it since. */ after?: Record<string, string | null>; patchSha?: string };
  approvals: ApprovalRequest[]; originalUntouchedBeforeApply: boolean; audit: { file: string; records: number; headHash: string; chainValid: boolean };
  limitations: string[]; nextSteps: string[]; events: RunEvent[]; phase: string; pid?: number;
}

const summarize = (s: SuiteResult | null): SuiteSummary | null => s && { ok: s.ok, noTests: s.noTests, passTotal: s.passTotal, failTotal: s.failTotal, commands: s.runs.map((r) => ({ command: r.command.join(" "), code: r.code, timedOut: r.timedOut, skipped: r.skipped, class: r.class, durationMs: r.durationMs })) };
export const runsDir = (root: string): string => path.join(root, ".aether", "runs");
export function listRuns(root: string): { runId: string; request: string; status: string; at: string; phase: string }[] {
  try { return fs.readdirSync(runsDir(root)).filter((f) => f.endsWith(".json")).flatMap((f) => { try { const j = JSON.parse(fs.readFileSync(path.join(runsDir(root), f), "utf-8")) as RunReport; return [{ runId: j.runId, request: j.request, status: j.status, at: j.startedAt, phase: j.phase }]; } catch { return []; } }).sort((a, b) => b.at.localeCompare(a.at)); } catch { return []; }
}
export function loadRun(root: string, runId: string): RunReport | null {
  if (!/^run-[a-z0-9-]{4,40}$/.test(runId)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(runsDir(root), `${runId}.json`), "utf-8")) as RunReport; } catch { return null; }
}

export async function runTask(opts: RunOptions): Promise<RunReport> {
  const t0 = Date.now(); const startedAt = new Date().toISOString();
  const request = redactSecrets(opts.request).slice(0, 2000); // the ONLY form of the request that the run, its report, the audit log and any model ever sees
  const root = fs.realpathSync(opts.root); const provider = opts.provider ?? new NoProvider();
  const runId = opts.runId ?? `run-${t0.toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const maxRepairs = Math.max(0, Math.min(5, opts.maxRepairs ?? 3)); const deadline = t0 + (opts.timeoutMs ?? 15 * 60_000);
  ensureLocalExclude([".aether/"], root);
  const audit = new AuditLog(path.join(root, ".aether", "audit", `${runId}.jsonl`), runId);
  const gateway = opts.gateway ?? new ApprovalGateway({ audit });
  const events: RunEvent[] = []; const errors: string[] = []; let seq = 0; let phase = "starting";
  const r: RunReport = { runId, request: request, status: "error", statusReason: "", startedAt, finishedAt: "", durationMs: 0, isolation: null, provider: { id: provider.id, used: false, errors }, investigation: null, plan: null, baseline: null, attempts: [], final: null, regressions: [], findings: [], filesChanged: [], diffStat: "", patchFile: null, patchBytes: 0, apply: { state: "not_requested" }, approvals: [], originalUntouchedBeforeApply: true, audit: { file: audit.file, records: 0, headHash: "", chainValid: true }, limitations: [], nextSteps: [], events, phase, pid: process.pid };
  const persist = (): void => { try { fs.mkdirSync(runsDir(root), { recursive: true }); r.phase = phase; r.events = events; fs.writeFileSync(path.join(runsDir(root), `${runId}.json`), JSON.stringify(r, null, 2), { mode: 0o600 }); } catch { /* best effort */ } };
  const emit = (agent: Role | "engine", type: string, message: string, data?: unknown): void => { const e: RunEvent = { seq: ++seq, ts: new Date().toISOString(), agent, type, message: redactSecrets(message).slice(0, 400), data }; events.push(e); audit.append(`event.${type}`, { agent, message: e.message, data }); opts.onEvent?.(e); };
  const setStep = (id: string, status: Plan["steps"][number]["status"], note?: string): void => { const s = r.plan?.steps.find((x) => x.id === id); if (s) { s.status = status; if (note) s.note = note; } persist(); };
  const finish = (status: RunStatus, reason: string): void => { r.status = status; r.statusReason = reason; audit.append("verification", { status, reason, baselineOk: r.baseline?.ok ?? null, finalOk: r.final?.ok ?? null, noTests: r.final?.noTests ?? r.baseline?.noTests ?? null, regressions: r.regressions, findings: r.findings.map((f) => ({ severity: f.severity, rule: f.rule, file: f.file })) }); emit("engine", "finish", `${status}: ${reason}`); persist(); };
  const logApproval = (q: ApprovalRequest): void => { audit.append(`approval.${q.status}`, { id: q.id, kind: q.kind, summary: q.summary, risk: q.risk, decidedBy: q.decidedBy }); };
  const memory = loadMemory(root);
  let sb: Sandbox | null = null; const before = fingerprint(root);

  try {
    emit("engine", "start", `run ${runId}`, { provider: provider.id, maxRepairs });
    phase = "sandbox"; sb = Sandbox.create(root, { runId, includeWorkingChanges: opts.includeWorkingChanges, audit, osJail: opts.osJail ?? parseJailMode(process.env.AETHER_OS_JAIL) ?? "auto" });
    r.isolation = sb.isolation(); persist();
    emit("engine", "sandbox", `isolated worktree at base ${sb.baseSha.slice(0, 8)} (${r.isolation.level} isolation)`);
    const ctx = ProjectContext.build(sb.root);
    const tb = (role: Role): ToolBox => new ToolBox(role, { sandbox: sb!, ctx, emit, audit });
    // One approval covers ONE exact command for this run's executions of it (baseline + attempts + repairs), never another command.
    const execTokens = new Map<string, string>();
    const approveExec = async (argv: string[], why: string): Promise<string | null> => {
      const d = argvDigest(argv); const have = execTokens.get(d); if (have) { const q = gateway.get(have.split(":")[1]); if (q && q.status === "approved") return have; }
      const q = await gateway.request({ kind: "exec", summary: `run ${argv.join(" ")}`, class: "approve", risk: "high", reasons: [why, "executes repository code in the sandbox"], target: argv.join(" "), binding: d, uses: maxRepairs + 3, preview: `${argv.join(" ")}\n(isolation: ${sb!.isolation().level}; OS jail ${sb!.isolation().jail.active ? "active" : "NOT active — runs with your user's privileges"})` });
      r.approvals.push(q); logApproval(q);
      if (q.status !== "approved") return null;
      const token = `exec:${q.id}`; execTokens.set(d, token); return token;
    };
    const commands = opts.testCommands ?? ctx.summary.testCommands;
    const guard = (): void => { if (Date.now() > deadline) throw new SandboxError("run_timeout", "The run exceeded its time budget."); };

    // 1 ── investigate
    phase = "investigate"; emit("investigator", "phase", "investigating");
    const hints0 = hintsFor(memory, []);
    const inv = await investigate(tb("investigator"), ctx, request, provider, hints0, errors);
    r.investigation = { summary: inv.summary, suspects: inv.suspects, relevant: inv.relevant.map((h: Hit) => ({ rel: h.rel, score: Math.round(h.score * 10) / 10, reasons: h.reasons.slice(0, 3) })), usedAI: inv.usedAI };
    if (inv.usedAI) r.provider.used = true;
    emit("investigator", "result", inv.summary, { suspects: inv.suspects });

    // 2 ── plan
    phase = "plan"; emit("planner", "phase", "planning");
    const hints = hintsFor(memory, inv.suspects);
    r.plan = await makePlan(request, inv, ctx, provider, hints, errors);
    if (r.plan.source === "ai") r.provider.used = true;
    emit("planner", "result", `${r.plan.steps.length} steps (${r.plan.source})`, { steps: r.plan.steps.map((s) => s.title) });
    const byRole = (role: string): string | undefined => r.plan!.steps.find((s) => s.role === role)?.id;
    for (const s of r.plan.steps) if (s.role === "investigator") s.status = "done";
    persist(); guard();

    // 3 ── baseline
    phase = "baseline"; emit("tester", "phase", "recording baseline (before any edit)");
    const stepBase = r.plan.steps.find((s) => s.role === "tester")?.id;
    if (stepBase) setStep(stepBase, "running");
    const baseline = await runSuite(tb("tester"), sb.root, commands, approveExec);
    r.baseline = summarize(baseline); if (stepBase) setStep(stepBase, "done", baseline.noTests ? "no test command detected" : baseline.ok ? "baseline green" : "baseline already failing");
    emit("tester", "result", baseline.noTests ? "no test command detected" : `baseline ${baseline.ok ? "passes" : "FAILS"} (${baseline.passTotal} pass / ${baseline.failTotal} fail)`);
    guard();

    // 4 ── execute / test / analyze / correct
    const implStep = byRole("implementer"); const testStep = r.plan.steps.filter((s) => s.role === "tester")[1]?.id;
    let suite: SuiteResult | null = null; let failure: FailureAnalysis | undefined; const tried: Edit[][] = [];
    for (let n = 0; n <= maxRepairs; n++) {
      guard();
      const kind = n === 0 ? "initial" : "repair";
      phase = kind === "initial" ? "execute" : "correct"; emit("implementer", "phase", kind === "initial" ? "implementing" : `repair attempt ${n}/${maxRepairs}`);
      if (implStep) setStep(implStep, "running");
      const out = await implement(tb("implementer"), ctx, { request: request, plan: r.plan, inv, provider, supplied: n === 0 ? opts.edits : undefined, failure, previous: tried, hints, errors });
      if ("unavailable" in out) {
        if (implStep) setStep(implStep, "failed", out.unavailable);
        r.limitations.push(out.unavailable); r.nextSteps.push("Set NEBIUS_API_KEY (or AETHER_BASE_URL for a local OpenAI-compatible server), or pass a patch with --patch <file>.");
        finish("needs_implementer", out.unavailable); break;
      }
      if (out.source === "provider") r.provider.used = true;
      tried.push(out.edits);
      const att: Attempt = { n, kind, source: out.source, edits: out.edits.map((e) => ({ path: e.path, action: e.action })), applied: out.applied, rejected: out.rejected, notes: out.notes, suite: null, failureClass: null };
      r.attempts.push(att);
      emit("implementer", "result", `${out.applied.length} edit(s) applied, ${out.rejected.length} rejected`, { applied: out.applied, rejected: out.rejected });
      if (!out.applied.length) {
        const why = out.rejected.length ? `no edit could be applied (${out.rejected[0].reason})` : errors.length ? `the implementer produced no usable edit (${errors[errors.length - 1].slice(0, 200)})` : "the implementer produced no usable edit";
        if (implStep) setStep(implStep, "failed", "no edit could be applied");
        finish("failed", why); break;
      }
      if (implStep) setStep(implStep, "done");
      phase = "test"; emit("tester", "phase", "running tests"); if (testStep) setStep(testStep, "running");
      suite = await runSuite(tb("tester"), sb.root, commands, approveExec);
      att.suite = summarize(suite); r.final = att.suite;
      emit("tester", "result", suite.noTests ? "no test command: cannot verify" : suite.ok ? "tests pass" : `tests FAIL (${suite.failTotal} failing)`, att.suite);
      if (suite.noTests || suite.ok) { if (testStep) setStep(testStep, "done"); break; }
      phase = "analyze"; failure = analyzeFailure(suite); att.failureClass = failure.class;
      emit("engine", "analysis", `failure class: ${failure.class}`, { failingTests: failure.failingTests.slice(0, 5), files: failure.failingFiles.slice(0, 5) });
      if (n === maxRepairs) { if (testStep) setStep(testStep, "failed", `still failing after ${maxRepairs} repair attempt(s)`); break; }
      if (n === 0 && opts.edits && !provider.available()) { if (testStep) setStep(testStep, "failed", "supplied patch fails and no provider can repair it"); r.limitations.push("The supplied patch fails its tests and no model provider is configured to repair it."); break; }
      const last = tried[tried.length - 1]; const prev = tried[tried.length - 2];
      if (prev && JSON.stringify(prev) === JSON.stringify(last)) { r.limitations.push("The repair repeated the previous edit: stopping (no progress)."); break; }
    }

    // 5 ── verify + review
    if (r.status === "error") {
      phase = "verify"; emit("engine", "phase", "verifying");
      const patch = sb.patch(); r.filesChanged = sb.changedFiles(); r.diffStat = sb.stat().trim(); r.patchBytes = Buffer.byteLength(patch);
      if (suite) r.regressions = findRegressions(baseline, suite);
      audit.append("files.modified", { files: r.filesChanged, bytes: r.patchBytes, patchSha: sha256(patch) });
      emit("security", "phase", "reviewing the diff");
      r.findings = reviewDiff(patch, r.filesChanged, r.plan.scope); const secStep = byRole("security"); if (secStep) setStep(secStep, r.findings.some((f) => f.severity === "high") ? "failed" : "done", `${r.findings.length} finding(s)`);
      emit("security", "result", `${r.findings.length} finding(s)`, r.findings.slice(0, 10));
      const high = r.findings.filter((f) => f.severity === "high");
      if (patch.trim()) { fs.mkdirSync(runsDir(root), { recursive: true }); r.patchFile = path.join(runsDir(root), `${runId}.patch`); fs.writeFileSync(r.patchFile, patch, { mode: 0o600 }); r.apply.patchSha = sha256(patch); }
      if (!r.filesChanged.length) finish("failed", "the run produced no change");
      else if (suite?.noTests) { r.limitations.push("No test or build command was detected, so the change cannot be verified automatically."); finish("unverified", "no test command: the patch is unverified"); }
      else if (!suite?.ok) finish("failed", `tests still failing after ${r.attempts.length - 1} repair attempt(s)`);
      else if (r.regressions.length) finish("failed", `regression against the baseline: ${r.regressions[0]}`);
      else if (high.length) finish("blocked", `high-severity security finding: ${high[0].rule} in ${high[0].file}`);
      else finish("verified", "tests and builds pass, no regression, no high-severity finding");
    }

    // 6 ── approval to apply (never silent)
    r.originalUntouchedBeforeApply = fingerprint(root) === before;
    if (r.status === "verified" && r.patchFile && opts.requestApply !== false) {
      phase = "approval"; const last = r.plan.steps[r.plan.steps.length - 1];
      const patchText = fs.readFileSync(r.patchFile, "utf-8"); const patchSha = sha256(patchText);
      const prot = protectedFiles(r.filesChanged.map((f) => f.path));
      const preview = [`Apply run ${runId} to your working tree`, r.diffStat, ...(prot.length ? [`⚠ PROTECTED FILES (they run code automatically or change what git trusts): ${prot.map((p) => `${p.path} [${p.why}]`).join("; ")}`] : []), ...r.findings.map((f) => `⚠ ${f.severity}: ${f.rule} ${f.file}${f.line ? ":" + f.line : ""} — ${f.message}`), `patch sha256 ${patchSha.slice(0, 16)}…`].join("\n");
      const req = await gateway.request({ kind: "apply.patch", summary: `apply ${r.filesChanged.length} file(s) from ${runId}`, class: "approve", risk: prot.length || r.findings.some((f) => f.severity !== "low") ? "high" : r.findings.length ? "medium" : "low", reasons: ["modifies your working tree", `${r.filesChanged.length} file(s)`, ...(prot.length ? [`${prot.length} protected file(s)`] : [])], target: r.filesChanged.map((f) => f.path).slice(0, 8).join(", ") + (r.filesChanged.length > 8 ? ", …" : ""), binding: patchSha, preview },
        (q) => { r.apply = { state: "pending", approvalId: q.id, detail: `awaiting approval ${q.id}`, patchSha }; r.approvals.push(q); logApproval(q); persist(); });
      r.approvals.push(req); r.apply.approvalId = req.id; logApproval(req);
      if (req.status === "approved") {
        // The approval covers THESE bytes. Re-read the file now: if it changed since the prompt, nothing is applied.
        const now = fs.readFileSync(r.patchFile, "utf-8");
        const ap = applyPatchToTree(root, now, { approval: `apply.patch:${req.id}` });
        r.apply = { ...r.apply, state: ap.ok ? "applied" : "refused", detail: ap.ok ? `${ap.files.length} file(s) applied` : ap.error, after: ap.ok ? ap.after : undefined };
        audit.append("apply", { ok: ap.ok, files: ap.files, error: ap.error, patchSha, after: ap.after }); emit("engine", "apply", ap.ok ? "patch applied after approval" : `apply refused: ${ap.error}`);
      } else if (req.status === "pending") { r.apply = { ...r.apply, state: "pending", detail: `approval ${req.id} is pending; or run: aether apply ${runId}` }; r.nextSteps.push(`Review the patch (${path.relative(root, r.patchFile)}) and approve, or run: aether apply ${runId}`); }
      else r.apply = { ...r.apply, state: "declined", detail: req.status };
      if (last) setStep(last.id, req.status === "denied" || req.status === "expired" ? "skipped" : "done", `apply: ${r.apply.state}`);
    } else if (r.status === "verified") r.apply.state = "n/a";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    errors.push(redactSecrets(msg)); finish(e instanceof SandboxError && ["not_a_repo", "no_commits"].includes(e.code) ? "blocked" : "error", redactSecrets(msg));
    if (e instanceof SandboxError && e.code === "not_a_repo") r.nextSteps.push("Run `git init` and make a first commit; the sandbox is built on git worktrees.");
  } finally {
    try { sb?.destroy(); } catch (e) { errors.push(`cleanup: ${e instanceof Error ? e.message : String(e)}`); }
  }

  r.limitations.push(...(r.isolation?.notes.filter((n) => /NOT an OS-level|NOT a container or VM/.test(n)) ?? []));
  if (!provider.available()) r.limitations.push("No model provider was available: investigation and planning were deterministic.");
  r.finishedAt = new Date().toISOString(); r.durationMs = Date.now() - t0;
  r.approvals = [...new Map(r.approvals.map((a) => [a.id, a])).values()];
  const recs = AuditLog.read(audit.file); r.audit = { file: audit.file, records: recs.length, headHash: audit.head, chainValid: AuditLog.verify(audit.file).ok };
  const strategies: string[] = []; const first = r.attempts[0];
  if (first) strategies.push(`implement:${first.source === "supplied" ? "supplied-patch" : "ai-patch"}`);
  for (const a of r.attempts.slice(1)) { const s = `repair:${r.attempts[a.n - 1]?.failureClass ?? "unknown"}`; if (!strategies.includes(s)) strategies.push(s); }
  const notes = r.attempts.filter((a) => a.notes).map((a) => ({ text: a.notes, source: "ai" as const, kind: "lesson" as const }));
  for (const a of r.attempts.slice(0, -1)) if (a.failureClass && r.status === "verified") notes.push({ text: `A ${a.failureClass} failure after editing ${a.applied.join(", ") || "files"} was resolved by a follow-up repair.`, source: "deterministic" as never, kind: "failure_pattern" as never });
  try { recordRun(root, { runId, request: r.request, status: r.status, attempts: r.attempts.length, durationMs: r.durationMs, files: r.filesChanged.map((f) => f.path), provider: provider.id, strategies, notes }); } catch { /* memory is best effort */ }
  persist();
  return r;
}

/** Apply a saved run patch later (`aether apply <runId>`). `approval` is a token from a settled apply.patch approval bound to these exact bytes. */
export function applySavedRun(root: string, runId: string, approval?: string): { ok: boolean; files: string[]; error?: string } {
  const f = path.join(runsDir(root), `${runId}.patch`);
  if (!/^run-[a-z0-9-]{4,40}$/.test(runId) || !fs.existsSync(f)) return { ok: false, files: [], error: `No saved patch for ${runId}.` };
  const res = applyPatchToTree(root, fs.readFileSync(f, "utf-8"), { approval });
  const log = new AuditLog(path.join(root, ".aether", "audit", `${runId}.jsonl`), runId); log.append("apply", { ok: res.ok, files: res.files, error: res.error, late: true, after: res.after });
  // Keep the run's own record truthful (dashboard, `aether runs`, open loops all read it).
  const rep = loadRun(root, runId);
  if (rep) { rep.apply = { ...rep.apply, state: res.ok ? "applied" : "refused", detail: res.ok ? `${res.files.length} file(s) applied (later, by you)` : res.error, after: res.ok ? res.after : rep.apply.after }; try { fs.writeFileSync(path.join(runsDir(root), `${runId}.json`), JSON.stringify(rep, null, 2), { mode: 0o600 }); } catch { /* best effort */ } }
  return res;
}

/** Digest an approval for reversing a run must be bound to (the saved patch bytes). */
export function revertBinding(root: string, runId: string): string | null { try { return sha256(fs.readFileSync(path.join(runsDir(root), `${runId}.patch`), "utf-8")); } catch { return null; } }
/** Takes an applied run back — only if every file still holds what AETHER wrote. Developer changes made since are never touched. */
export function revertSavedRun(root: string, runId: string, approval?: string): { ok: boolean; files: string[]; conflicts: string[]; error?: string } {
  if (!/^run-[a-z0-9-]{4,40}$/.test(runId)) return { ok: false, files: [], conflicts: [], error: "Bad run id." };
  const rep = loadRun(root, runId); const bind = revertBinding(root, runId);
  if (!rep || bind === null) return { ok: false, files: [], conflicts: [], error: `No saved patch for ${runId}.` };
  if (rep.apply.state !== "applied" || !rep.apply.after) return { ok: false, files: [], conflicts: [], error: `Run ${runId} has no recorded applied state (state: ${rep.apply.state}): nothing to revert.` };
  try { consumeApproval(approval, { kinds: ["revert.patch"], binding: bind }); } catch (e) { return { ok: false, files: [], conflicts: [], error: `Approval rejected: ${e instanceof ApprovalError ? e.message : "invalid"}` }; }
  const res = revertApplied(root, fs.readFileSync(path.join(runsDir(root), `${runId}.patch`), "utf-8"), rep.apply.after);
  const log = new AuditLog(path.join(root, ".aether", "audit", `${runId}.jsonl`), runId); log.append("revert", { ok: res.ok, files: res.files, conflicts: res.conflicts, error: res.error });
  if (res.ok) { rep.apply = { ...rep.apply, state: "reverted", detail: `${res.files.length} file(s) restored` }; try { fs.writeFileSync(path.join(runsDir(root), `${runId}.json`), JSON.stringify(rep, null, 2), { mode: 0o600 }); } catch { /* best effort */ } }
  return res;
}

export function renderReportMarkdown(r: RunReport): string {
  const L: string[] = [];
  const suite = (s: SuiteSummary | null): string => (!s ? "not run" : s.noTests ? "no test command" : `${s.ok ? "PASS" : "FAIL"} (${s.passTotal} pass / ${s.failTotal} fail) — ${s.commands.map((c) => `${c.command} → ${c.timedOut ? "timeout" : c.skipped ? "skipped" : c.code}`).join("; ")}`);
  L.push(`# AETHER engineering report — ${r.runId}`, "", `**Request:** ${r.request}`, `**Status:** ${r.status.toUpperCase()} — ${r.statusReason}`, `**Duration:** ${(r.durationMs / 1000).toFixed(1)}s · **Provider:** ${r.provider.id}${r.provider.used ? " (used)" : " (not used)"} · **Isolation:** ${r.isolation?.level ?? "n/a"} (OS jail: ${r.isolation?.jail?.active ? "active — no network, no host PIDs, read-only filesystem except the workspace" : "not active"}${r.isolation?.jail && !r.isolation.jail.active && r.isolation.jail.reason ? ` — ${r.isolation.jail.reason}` : ""})`, "");
  if (r.investigation) L.push("## Investigation", r.investigation.summary, "", `Suspects: ${r.investigation.suspects.join(", ") || "none"}`, "");
  if (r.plan) { L.push(`## Plan (${r.plan.source})`, ...r.plan.steps.map((s) => `- [${s.status === "done" ? "x" : " "}] **${s.id}** (${s.role}) ${s.title}${s.note ? ` — _${s.note}_` : ""}`), ""); }
  L.push("## Verification", `- Baseline (before edits): ${suite(r.baseline)}`);
  for (const a of r.attempts) L.push(`- Attempt ${a.n} (${a.kind}, ${a.source}): applied ${a.applied.join(", ") || "nothing"}${a.rejected.length ? `; rejected ${a.rejected.map((x) => `${x.path} (${x.reason})`).join(", ")}` : ""} → ${suite(a.suite)}${a.failureClass ? ` [${a.failureClass}]` : ""}`);
  L.push(`- Final: ${suite(r.final)}`, `- Regressions vs baseline: ${r.regressions.length ? r.regressions.join("; ") : "none"}`, "");
  L.push("## Security review", ...(r.findings.length ? r.findings.map((f) => `- **${f.severity}** ${f.rule} — ${f.file}${f.line ? ":" + f.line : ""}: ${f.message}`) : ["No findings."]), "");
  L.push("## Change", r.filesChanged.length ? "```\n" + r.diffStat + "\n```" : "No change.", `Apply to your working tree: **${r.apply.state}**${r.apply.detail ? ` — ${r.apply.detail}` : ""}. Your original tree was ${r.originalUntouchedBeforeApply ? "untouched until then" : "MODIFIED by something else during the run"}.`, "");
  if (r.approvals.length) L.push("## Approvals", ...r.approvals.map((a) => `- ${a.kind}: ${a.status}${a.decidedBy ? ` by ${a.decidedBy}` : ""} — ${a.summary}`), "");
  L.push("## Audit", `${r.audit.records} records, hash chain ${r.audit.chainValid ? "valid" : "BROKEN"}, head \`${r.audit.headHash.slice(0, 16)}…\` (${r.audit.file})`, "");
  if (r.limitations.length) L.push("## Limitations", ...[...new Set(r.limitations)].map((l) => `- ${l}`), "");
  if (r.nextSteps.length) L.push("## Next steps", ...r.nextSteps.map((l) => `- ${l}`), "");
  return L.join("\n");
}
export { classifyCommand, gitRun };
