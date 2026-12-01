import * as path from "path";
import { gitRun, type GitResult } from "../../lib/git";
import { classifyGit, type Decision } from "../policy";
import type { AuditLog } from "../audit";
import { consumeApproval, argvDigest, ApprovalError } from "../approval";

/** Which approval kinds may authorize which approve-class git subcommand. */
const KINDS_FOR: Record<string, string[]> = { commit: ["git.commit"], push: ["git.push"], fetch: ["git.fetch"], "ls-remote": ["git.fetch"], apply: ["apply.patch", "revert.patch"] };

export class PolicyDenied extends Error {
  constructor(readonly argv: string[], readonly reason: string) { super(`Refused by policy: git ${argv.slice(0, 3).join(" ")} — ${reason}`); }
}

/**
 * The ONLY way OATH talks to git. argv array → policy → hardened environment → audit.
 * Hardening: no fsmonitor/hook-path/pager from an untrusted repo config, literal pathspecs (a file called ":(top)x" is just a file).
 */
export class GitExec {
  readonly cwd: string;
  constructor(cwd: string, private audit?: AuditLog, private approved = new Set<string>()) { this.cwd = path.resolve(cwd); }

  /** Class check only. */
  classify(args: string[]): Decision { return classifyGit(args); }

  /** Runs a command classified `auto`. `approve`-class commands need `allow(kind)` from a settled approval; `deny` never runs. */
  run(args: string[], opts: { input?: string; timeoutMs?: number; approvedKind?: string; /** Digest of the exact action the approval was given for (defaults to the argv). */ binding?: string; readOnly?: boolean } = {}): GitResult {
    const d = classifyGit(args);
    if (d.class === "deny") { this.audit?.append("git.denied", { argv: args, reason: d.reason }); throw new PolicyDenied(args, d.reason); }
    if (d.class === "approve") {
      // `approvedKind` is not a label: it must name a settled, unexpired, unconsumed approval of the RIGHT kind, bound to THIS action.
      if (!opts.approvedKind) { this.audit?.append("git.unapproved", { argv: args }); throw new PolicyDenied(args, "requires an approved request"); }
      try { consumeApproval(opts.approvedKind, { kinds: KINDS_FOR[args[0]] ?? ["__none__"], binding: opts.binding ?? argvDigest(args) }); }
      catch (e) { const why = e instanceof ApprovalError ? e.message : "approval check failed"; this.audit?.append("git.approval_invalid", { argv: args, code: e instanceof ApprovalError ? e.code : "error" }); throw new PolicyDenied(args, `approval rejected: ${why}`); }
    }
    const hardened = ["-c", "core.fsmonitor=false", "-c", "core.pager=cat", "-c", "protocol.ext.allow=never", "-c", "core.quotepath=false", ...args];
    const r = gitRun(hardened, { cwd: this.cwd, input: opts.input, timeoutMs: opts.timeoutMs, readOnly: opts.readOnly ?? d.class === "auto", env: { GIT_LITERAL_PATHSPECS: "1" } });
    this.audit?.append("git.exec", { argv: args, class: d.class, approvedKind: opts.approvedKind, code: r.code, timedOut: r.timedOut, stderr: r.stderr.slice(0, 500) });
    return r;
  }
  /** stdout of a read command, or null on failure. */
  read(args: string[]): string | null { const r = this.run(args, { readOnly: true }); return r.ok ? r.stdout : null; }
}
