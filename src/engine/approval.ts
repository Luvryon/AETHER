// The approval gateway. An approval is a CAPABILITY, not a flag:
//   - it names the action, the target, the reason, the risk, the consequences and an execution preview (all mandatory);
//   - it is bound to a digest of the exact action (argv, patch bytes, branch tip) where the kind needs one;
//   - it is single-use (or use-counted), it expires, and executors must CONSUME it: `consumeApproval(token, {kinds, binding})`.
// An approval for one action therefore cannot authorize another action, a different command, or a changed patch.
import * as crypto from "crypto";
import type { AuditLog } from "./audit";
import type { PolicyClass } from "./policy";

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";
export type Risk = "low" | "medium" | "high";
const RANK: Record<Risk, number> = { low: 0, medium: 1, high: 2 };

export interface ApprovalRequest {
  id: string;
  ts: string;
  kind: string;               // e.g. "git.commit", "git.push", "apply.patch", "exec"
  /** What will be done, in words. */
  action: string;
  /** The resource it is done to: a path, a branch@remote, a command line. */
  target: string;
  /** Why it is being asked (first of `reasons`). */
  reason: string;
  summary: string;
  class: PolicyClass;
  risk: Risk;
  reasons: string[];
  /** What changes in the world if you say yes, and how far it can be undone. */
  consequences: string;
  preview: string;            // exactly what will happen; already redacted by the producer
  /** Digest of the exact action this approval covers (argv / patch / branch tip). Executors must present the same digest. */
  binding?: string;
  expiresAt: string;
  maxUses: number;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedAt?: string;
}
export type NewApproval = {
  kind: string; summary: string; class: PolicyClass; risk: Risk; reasons: string[]; preview: string;
  /** Mandatory: the resource the action touches. */
  target: string;
  action?: string; consequences?: string; reason?: string; binding?: string; ttlMs?: number; uses?: number;
};
/** Interactive deciders (CLI prompt) answer synchronously from the human at the terminal. */
export type Decider = (req: ApprovalRequest) => Promise<boolean> | boolean;

export interface KindInfo { action: string; consequences: string; minRisk: Risk; requiresBinding: boolean }
export const KIND_INFO: Record<string, KindInfo> = {
  "git.commit": { action: "Create a git commit", consequences: "A new commit is added to the current branch of your repository. Until it is pushed it can be undone locally (git reset --soft HEAD~1).", minRisk: "medium", requiresBinding: false },
  "git.push": { action: "Publish commits to a remote repository", consequences: "The commits become visible to everyone with access to the remote and may start CI or deployments. Published history cannot be reliably recalled. AETHER never force-pushes.", minRisk: "high", requiresBinding: true },
  "git.fetch": { action: "Read from a remote repository over the network", consequences: "Contacts the remote and updates remote-tracking refs. Your branches and files are not changed.", minRisk: "low", requiresBinding: false },
  "apply.patch": { action: "Apply a patch to your working tree", consequences: "Files in your working tree are created, modified or deleted. While they are unchanged afterwards, `aether revert <run>` restores the previous content.", minRisk: "medium", requiresBinding: true },
  "revert.patch": { action: "Reverse a previously applied patch in your working tree", consequences: "Files AETHER changed are restored to their previous content. Refused if you changed any of them since.", minRisk: "medium", requiresBinding: true },
  "exec": { action: "Run a command in the sandbox", consequences: "Repository-defined code executes. With the OS jail active it has no network and a read-only filesystem outside the workspace; without it, it runs with your user's privileges.", minRisk: "high", requiresBinding: true },
  "mcp.tool": { action: "Run an AETHER tool that modifies files or uses the network", consequences: "The tool runs in your project directory with your user's privileges and may write files or contact the network, as described in the preview.", minRisk: "medium", requiresBinding: true },
};

export const sha256 = (s: string | Buffer): string => crypto.createHash("sha256").update(s).digest("hex");
/** Digest of an argv: what an `exec`/`git` approval is bound to. Unambiguous (JSON), so ["a b"] differs from ["a","b"]. */
export const argvDigest = (argv: string[]): string => sha256(JSON.stringify(argv));

// ── capabilities (process-wide, in memory): the executors' proof that a human said yes to THIS action ──
interface Capability { id: string; kind: string; binding?: string; remaining: number; expiresAt: number }
const capabilities = new Map<string, Capability>();
export class ApprovalError extends Error { constructor(readonly code: "unknown" | "wrong_kind" | "binding_mismatch" | "expired" | "used" | "missing", message: string) { super(message); } }
function mint(r: ApprovalRequest): void {
  const now = Date.now();
  for (const [k, c] of capabilities) if (c.expiresAt < now - 3_600_000 || c.remaining <= 0) capabilities.delete(k);
  capabilities.set(r.id, { id: r.id, kind: r.kind, binding: r.binding, remaining: r.maxUses, expiresAt: Date.parse(r.expiresAt) });
}
/** Throws unless `token` ("<kind>:<id>" or "<id>") names a settled, approved, unexpired approval of one of `want.kinds` whose binding equals `want.binding`. Spends one use. */
export function consumeApproval(token: unknown, want: { kinds: string[]; binding?: string }): void {
  if (typeof token !== "string" || !token) throw new ApprovalError("missing", "No approval was presented.");
  const i = token.indexOf(":"); const claimed = i === -1 ? null : token.slice(0, i); const id = i === -1 ? token : token.slice(i + 1);
  const c = capabilities.get(id);
  if (!c) throw new ApprovalError("unknown", "That is not an approved request.");
  if (!want.kinds.includes(c.kind) || (claimed !== null && claimed !== c.kind)) throw new ApprovalError("wrong_kind", `The approval is for ${c.kind}, not for ${want.kinds.join(" / ")}.`);
  if (Date.now() > c.expiresAt) { capabilities.delete(id); throw new ApprovalError("expired", "The approval has expired."); }
  if (c.remaining <= 0) throw new ApprovalError("used", "The approval was already used.");
  if (c.binding !== undefined && c.binding !== want.binding) throw new ApprovalError("binding_mismatch", "The approval was given for a different action than the one being executed.");
  if (c.binding === undefined && KIND_INFO[c.kind]?.requiresBinding) throw new ApprovalError("binding_mismatch", "This kind of approval must be bound to the exact action.");
  c.remaining--;
}

export interface GatewayOptions {
  audit?: AuditLog;
  decider?: Decider;
  /** Pre-approval from a flag the human typed (--yes). Never applies to `deny`. Never set by NL/MCP paths. */
  yes?: boolean;
  /** Deferred mode (server/MCP): wait for decide(); 0 = do not wait, return pending. */
  waitMs?: number;
  /** How long a deferred approval stays decidable. Default 30 minutes. */
  ttlMs?: number;
}

export class ApprovalGateway {
  private store = new Map<string, ApprovalRequest>();
  private waiters = new Map<string, (r: ApprovalRequest) => void>();
  private runs = new Map<string, () => Promise<unknown>>();
  private timers = new Map<string, NodeJS.Timeout>();
  constructor(private opts: GatewayOptions = {}) {}

  list(status?: ApprovalStatus): ApprovalRequest[] { return [...this.store.values()].filter((r) => !status || r.status === status); }
  get(id: string): ApprovalRequest | undefined { return this.store.get(id); }

  private log(kind: string, r: ApprovalRequest): void { this.opts.audit?.append(kind, { id: r.id, kind: r.kind, action: r.action, target: r.target, class: r.class, risk: r.risk, status: r.status, summary: r.summary, reasons: r.reasons, binding: r.binding, decidedBy: r.decidedBy }); }

  private create(n: NewApproval): ApprovalRequest {
    const info = KIND_INFO[n.kind];
    const action = (n.action ?? info?.action ?? "").trim(); const consequences = (n.consequences ?? info?.consequences ?? "").trim();
    const reason = (n.reason ?? n.reasons?.[0] ?? "").trim(); const target = (n.target ?? "").trim();
    for (const [name, v] of Object.entries({ summary: n.summary, action, target, reason, consequences, preview: n.preview })) if (typeof v !== "string" || !v.trim()) throw new Error(`Approval request is incomplete: "${name}" is required (action, target, reason, risk, consequences and an execution preview must all be shown to the approver).`);
    if (!(n.risk in RANK)) throw new Error("Approval request is incomplete: \"risk\" must be low, medium or high.");
    if (info?.requiresBinding && !n.binding) throw new Error(`Approval request for ${n.kind} must be bound to the exact action (binding digest).`);
    const risk: Risk = info && RANK[info.minRisk] > RANK[n.risk] ? info.minRisk : n.risk; // a caller cannot lower the risk below the kind's floor
    const now = Date.now(); const ttl = Math.max(1000, n.ttlMs ?? this.opts.ttlMs ?? 30 * 60_000);
    const r: ApprovalRequest = { id: crypto.randomBytes(6).toString("hex"), ts: new Date(now).toISOString(), kind: n.kind, action, target, reason, summary: n.summary, class: n.class, risk, reasons: n.reasons, consequences, preview: n.preview, binding: n.binding, expiresAt: new Date(now + ttl).toISOString(), maxUses: Math.max(1, Math.min(50, n.uses ?? 1)), status: "pending" };
    this.store.set(r.id, r);
    return r;
  }
  private settle(r: ApprovalRequest, status: ApprovalStatus, by: string): ApprovalRequest {
    if (r.status !== "pending") return r;
    clearTimeout(this.timers.get(r.id)); this.timers.delete(r.id);
    r.status = status; r.decidedBy = by; r.decidedAt = new Date().toISOString();
    if (status === "approved") mint(r);
    this.log(`approval.${status}`, r);
    this.waiters.get(r.id)?.(r); this.waiters.delete(r.id);
    return r;
  }

  /** The single entry point every privileged step goes through. Resolves when the request is settled (or pending if waitMs=0). */
  async request(n: NewApproval, onCreated?: (r: ApprovalRequest) => void): Promise<ApprovalRequest> {
    const r = this.create(n);
    this.log("approval.requested", r);
    onCreated?.(r); // lets a caller publish "awaiting approval <id>" BEFORE it blocks on the decision
    if (n.class === "deny") return this.settle(r, "denied", "policy");
    if (n.class === "auto") return this.settle(r, "approved", "policy");
    if (this.opts.decider) return this.settle(r, (await this.opts.decider(r)) ? "approved" : "denied", "human");
    if (this.opts.yes) return this.settle(r, "approved", "flag:--yes");
    const wait = this.opts.waitMs ?? 0;
    if (wait <= 0) return r;
    return new Promise<ApprovalRequest>((resolve) => {
      this.waiters.set(r.id, resolve);
      this.timers.set(r.id, setTimeout(() => { if (r.status === "pending") this.settle(r, "expired", "timeout"); }, wait));
    });
  }

  /** Deferred execution (MCP): store the work with the request; `resolve()` runs it only if approved, unexpired and still the same action. */
  async defer<T>(n: NewApproval, run: () => Promise<T>): Promise<ApprovalRequest> {
    const r = this.create(n);
    this.log("approval.requested", r);
    if (n.class === "deny") return this.settle(r, "denied", "policy");
    this.runs.set(r.id, run);
    return r;
  }
  /** Decide a pending request from an authenticated actor (CLI human, MCP tool call, dashboard user). */
  async resolve(id: string, approve: boolean, by: string): Promise<{ request: ApprovalRequest; result?: unknown; error?: string }> {
    const r = this.store.get(id);
    if (!r) throw new Error(`Unknown approval id: ${id}`);
    if (r.status !== "pending") return { request: r, error: `already ${r.status}` };
    if (r.class === "deny") return { request: this.settle(r, "denied", "policy"), error: "denied by policy" };
    if (Date.now() > Date.parse(r.expiresAt)) { this.runs.delete(id); return { request: this.settle(r, "expired", "timeout"), error: "the approval expired before it was decided; ask for the action again" }; }
    this.settle(r, approve ? "approved" : "denied", by);
    const run = this.runs.get(id); this.runs.delete(id);
    if (approve && run) {
      try { return { request: r, result: await run() }; }
      catch (e) { return { request: r, error: e instanceof Error ? e.message : String(e) }; }
    }
    return { request: r };
  }
}
