// The ONE business-logic facade behind MCP and the local dashboard server (the CLI uses the same engine modules directly).
// Adapters validate input and render output; every decision lives in the engine. Mutating Git work is deferred behind approvals.
import * as fs from "fs";
import * as path from "path";
import { ensureLocalExclude } from "../lib/git";
import { AuditLog } from "./audit";
import { ApprovalGateway, type ApprovalRequest } from "./approval";
import { defaultProvider, type Provider } from "./provider";
import { ProjectContext } from "./context";
import { KnowledgeGraph, buildIntelligence, type ImpactReport, type SearchResult } from "./knowledge";
import { openRepo, type Repo } from "./git/repo";
import { getStatus } from "./git/status";
import { planAdd, executeAdd, planUnstage, executeUnstage, type AddPlan } from "./git/stage";
import { planBranch, executeBranch, type BranchMode } from "./git/branch";
import { analyzeStaged, planCommit, executeCommit, renderCommitPreview, loadOathConfig } from "./git/commit";
import { planPush, executePush, renderPushPreview, pushBinding } from "./git/push";
import { runTask, listRuns, loadRun, runsDir, type RunReport } from "./runner";
import { validateEdits, type Edit } from "./agents";
import { loadMemory, strategyScores } from "./memory";
import { markInterruptedRuns } from "./recovery";

export interface PendingView { id: string; kind: string; summary: string; risk: string; reasons: string[]; preview: string; ts: string; status: string }
const view = (r: ApprovalRequest): PendingView => ({ id: r.id, kind: r.kind, summary: r.summary, risk: r.risk, reasons: r.reasons, preview: r.preview, ts: r.ts, status: r.status });
const RUN_ID = /^run-[a-z0-9-]{4,40}$/;

export class AetherService {
  readonly root: string; readonly gateway: ApprovalGateway; readonly provider: Provider; readonly audit: AuditLog;
  private chain: Promise<unknown> = Promise.resolve();
  private active = new Map<string, { request: string; startedAt: string }>();
  constructor(root: string, opts: { provider?: Provider; approvalWaitMs?: number } = {}) {
    this.root = fs.realpathSync(root); this.provider = opts.provider ?? defaultProvider();
    ensureLocalExclude([".aether/"], this.root);
    try { markInterruptedRuns(this.root); } catch { /* best effort */ }
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    this.audit = new AuditLog(path.join(this.root, ".aether", "audit", `service-${day}.jsonl`), `service-${day}`);
    this.gateway = new ApprovalGateway({ audit: this.audit, waitMs: opts.approvalWaitMs ?? 30 * 60_000 });
  }
  /** Git operations on one working tree must not interleave. */
  private serial<T>(fn: () => Promise<T> | T): Promise<T> { const p = this.chain.then(fn, fn); this.chain = p.catch(() => undefined); return p; }
  private repo(): Repo { return openRepo(this.root); }

  // ── read ───────────────────────────────────────────────────────────────────
  context(query?: string, limit = 8): { summary: ProjectContext["summary"]; hits: ReturnType<ProjectContext["retrieve"]> } { const c = ProjectContext.build(this.root); return { summary: c.summary, hits: query ? c.retrieve(query, Math.max(1, Math.min(20, limit))) : [] }; }
  /** Full knowledge graph + ranked search (offline-first). */
  intelligence(query?: string, limit = 10): { summary: ProjectContext["summary"]; graph: ReturnType<KnowledgeGraph["summary"]>; hits: SearchResult[] } {
    const { context: c, graph } = buildIntelligence(this.root);
    const hits = query ? graph.search(query, Math.max(1, Math.min(20, limit))) : [];
    return { summary: c.summary, graph: graph.summary(), hits };
  }
  /** Change impact analysis for relative paths. */
  impact(changed: string[]): ImpactReport {
    return KnowledgeGraph.build(this.root).impactOf(changed);
  }
  /** Best-effort cross-file references for a symbol. */
  references(name: string, opts: { file?: string; max?: number } = {}) {
    return KnowledgeGraph.build(this.root).findReferences(name, opts);
  }
  gitStatus() { return this.serial(() => getStatus(this.repo())); }
  memory() { const m = loadMemory(this.root); return { strategies: strategyScores(m, 1), verifiedNotes: m.entries.filter((e) => e.verified).length, unverifiedNotes: m.entries.filter((e) => !e.verified).length, history: m.history.slice(-20).reverse() }; }

  // ── git: harmless steps run directly; risky ones become approvals ──────────
  gitStage(o: { paths?: string[]; all?: boolean; skipSensitive?: boolean }) {
    return this.serial(() => {
      const repo = this.repo(); let plan: AddPlan = planAdd(repo, o.all ? "all" : o.paths ?? []);
      if (plan.blocked) return { ok: false as const, error: plan.blocked, staged: [] as string[] };
      // Callers of the service (models, dashboards) can NEVER override the secret guard: informed approval is a human, terminal-side act.
      // `skipSensitive` is the opposite of an override: it stages everything EXCEPT secret-class files and reports exactly what it left out.
      let skipped: { path: string; why: string }[] = [];
      if (o.all && o.skipSensitive) {
        skipped = plan.files.filter((f) => f.sensitive).map((f) => ({ path: f.path, why: f.sensitive as string }));
        const keep = plan.files.filter((f) => !f.sensitive).map((f) => f.path);
        if (!keep.length) return { ok: false as const, error: `Nothing to stage except secret-class files: ${skipped.map((x) => x.path).join(", ")}`, staged: [] as string[], skipped };
        plan = planAdd(repo, keep); if (plan.blocked) return { ok: false as const, error: plan.blocked, staged: [] as string[] };
      }
      const r = executeAdd(repo, plan, {});
      return { ok: r.ok, staged: r.staged, error: r.error, refused: r.refused.map((x) => ({ path: x.path, why: x.sensitive })), skipped, warnings: plan.warnings };
    });
  }
  gitUnstage(paths: string[]) { return this.serial(() => { const repo = this.repo(); const r = executeUnstage(repo, planUnstage(repo, paths)); return r; }); }
  gitBranch(o: { name: string; mode: BranchMode }) { return this.serial(() => { const repo = this.repo(); const plan = planBranch(repo, o); const r = executeBranch(repo, plan); return { ...r, warnings: plan.warnings, noop: plan.noop }; }); }

  async gitCommit(o: { message?: string; strict?: boolean }) {
    return this.serial(async () => {
      const repo = this.repo(); const strict = o.strict ?? loadOathConfig(repo.root).conventional;
      const an = await analyzeStaged(repo, this.provider, strict);
      if (!an.review.files.length) return { status: "blocked" as const, reason: "Nothing is staged. Stage files first." };
      if (!o.message?.trim()) return { status: "needs_message" as const, suggestions: an.suggestions, stat: an.review.stat, aiUsed: an.aiUsed };
      const plan = planCommit(repo, { message: o.message, strict });
      if (plan.blocked) return { status: "blocked" as const, reason: plan.blocked, suggestions: an.suggestions.slice(0, 3) };
      let id = "";
      const req = await this.gateway.defer({ kind: "git.commit", summary: `commit "${plan.message}"`, class: "approve", risk: "medium", reasons: ["creates a commit in the repository"], target: `${plan.files.length} staged file(s) on ${plan.branch ?? "detached HEAD"}`, binding: plan.stateHash, preview: renderCommitPreview(plan) }, async () => executeCommit(this.repo(), plan, "git.commit:" + id));
      id = req.id; return { status: "pending_approval" as const, approvalId: req.id, preview: req.preview };
    });
  }
  async gitPush(o: { remote?: string; branch?: string; setUpstream?: boolean }) {
    return this.serial(async () => {
      const repo = this.repo(); const plan = planPush(repo, o);
      if (plan.blocked) return { status: "blocked" as const, reason: plan.blocked, kind: plan.blockedKind };
      let id = "";
      const req = await this.gateway.defer({ kind: "git.push", summary: `push ${plan.branch} to ${plan.remote}`, class: "approve", risk: "high", reasons: ["publishes commits to a remote repository", `remote ${plan.remote}`, `branch ${plan.branch}`], target: `${plan.branch} → ${plan.remote}`, binding: pushBinding(plan), preview: renderPushPreview(plan) }, async () => executePush(this.repo(), plan, "git.push:" + id));
      id = req.id; return { status: "pending_approval" as const, approvalId: req.id, preview: req.preview };
    });
  }

  // ── approvals ──────────────────────────────────────────────────────────────
  approvals(status?: "pending" | "approved" | "denied" | "expired"): PendingView[] { return this.gateway.list(status).map(view).reverse(); }
  async decide(id: string, approve: boolean, by: string) { const r = await this.gateway.resolve(id, approve, by); return { approval: view(r.request), result: r.result, error: r.error }; }

  // ── autonomous runs ────────────────────────────────────────────────────────
  startRun(o: { request: string; maxRepairs?: number; edits?: unknown; includeWorkingChanges?: boolean }): { runId: string } {
    if (this.active.size) throw new Error("A run is already active in this workspace; wait for it to finish.");
    let edits: Edit[] | undefined; if (o.edits !== undefined) { const v = validateEdits(o.edits); if (!v) throw new Error('"edits" is not a valid edit list.'); edits = v.edits; }
    const runId = `run-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
    this.active.set(runId, { request: o.request.slice(0, 500), startedAt: new Date().toISOString() });
    void runTask({ root: this.root, request: o.request, provider: this.provider, gateway: this.gateway, runId, maxRepairs: o.maxRepairs, edits, includeWorkingChanges: o.includeWorkingChanges })
      .catch((e) => this.audit.append("run.crashed", { runId, error: e instanceof Error ? e.message : String(e) }))
      .finally(() => this.active.delete(runId));
    return { runId };
  }
  getRun(runId: string): RunReport | { runId: string; status: "starting"; request: string; events: [] } | null {
    if (!RUN_ID.test(runId)) return null;
    const r = loadRun(this.root, runId); if (r) return r;
    const a = this.active.get(runId); return a ? { runId, status: "starting", request: a.request, events: [] } : null;
  }
  runs() {
    // A run stays "active" until its apply approval is decided, but its VERIFIED result exists long before that: show the real snapshot
    // (final status once the run reached the approval phase, the real phase while it executes), never a blanket "running · starting".
    const live = [...this.active.entries()].map(([runId, a]) => {
      const snap = loadRun(this.root, runId);
      if (snap && snap.phase === "approval") return { runId, request: a.request, status: snap.status as string, at: a.startedAt, phase: "approval" };
      return { runId, request: a.request, status: "running", at: a.startedAt, phase: snap?.phase ?? "starting" };
    });
    const disk = listRuns(this.root).filter((r) => !this.active.has(r.runId));
    return [...live, ...disk];
  }
  patchOf(runId: string): string | null { if (!RUN_ID.test(runId)) return null; try { return fs.readFileSync(path.join(runsDir(this.root), `${runId}.patch`), "utf-8"); } catch { return null; } }
  auditOf(runId: string) { if (!RUN_ID.test(runId)) return null; const f = path.join(this.root, ".aether", "audit", `${runId}.jsonl`); if (!fs.existsSync(f)) return null; return { records: AuditLog.read(f), verification: AuditLog.verify(f) }; }
}
