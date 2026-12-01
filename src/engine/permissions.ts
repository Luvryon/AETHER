// The permission architecture. Permissions are DECLARED by every tool and DECIDED here, in code, from facts the runtime knows
// (who is acting, what scope, whether an OS jail is active, what the operator pre-authorized). Nothing a model says can widen a grant.
//
//   allow   → proceed
//   approve → the approval gateway must produce a settled, bound approval first
//   deny    → can never be approved (privileged commands, deployment, a role acting outside its grants)
import type { AuditLog } from "./audit";
import { classifyGit } from "./policy";

export const PERMISSIONS = [
  "read",          // read-only inspection
  "create",        // workspace file creation
  "modify",        // workspace file modification
  "test",          // test execution (runs repository code)
  "build",         // build execution (runs repository code)
  "install",       // dependency installation
  "git.stage",     // git staging
  "git.branch",    // create / switch a local branch (never discards work)
  "git.commit",    // git commit
  "git.push",      // git push
  "destructive",   // deleting or overwriting existing content
  "network",       // external network access
  "privileged",    // sudo, mount, chown … never granted
  "deploy",        // publishing a release / infrastructure change … never granted (AETHER has no such capability)
] as const;
export type Permission = (typeof PERMISSIONS)[number];
/** Where the action lands: the disposable sandbox worktree, the developer's workspace, or a remote system. */
export type Scope = "sandbox" | "workspace" | "remote";
export interface Declaration { permissions: Permission[]; scope: Scope; /** Extra permissions that depend on the arguments (e.g. `fix: true`). */ extra?: (args: Record<string, unknown>) => Permission[]; humanGate?: boolean; note: string }

/** Permissions an operator may pre-authorize (flag / AETHER_PREAUTH). Commit, push, destructive work, privileged and deploy can never be. */
export const PREAUTHORIZABLE: readonly Permission[] = ["test", "build", "install", "network", "modify"];

export class Grants {
  private set: Set<Permission>;
  constructor(preauthorized: Iterable<Permission> = []) { this.set = new Set([...preauthorized].filter((p) => PREAUTHORIZABLE.includes(p))); }
  has(p: Permission): boolean { return this.set.has(p); }
  list(): Permission[] { return [...this.set]; }
  /** From AETHER_PREAUTH="test,build,install". Read from the process environment only — never from a file inside the repository. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): Grants {
    const want = (env.AETHER_PREAUTH ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return new Grants(want.filter((w): w is Permission => (PERMISSIONS as readonly string[]).includes(w)));
  }
}

// ── tables ───────────────────────────────────────────────────────────────────
/** Tools the autonomous agents can call (src/engine/agents.ts ToolBox). */
export const AGENT_TOOLS: Record<string, Declaration> = {
  read_file: { permissions: ["read"], scope: "sandbox", note: "read a file in the sandbox worktree" },
  list_files: { permissions: ["read"], scope: "sandbox", note: "list a directory in the sandbox worktree" },
  search: { permissions: ["read"], scope: "sandbox", note: "rank files by relevance" },
  git_log: { permissions: ["read"], scope: "sandbox", note: "recent commit subjects" },
  diff: { permissions: ["read"], scope: "sandbox", note: "the sandbox diff against its base" },
  write_file: { permissions: ["create", "modify"], scope: "sandbox", note: "create or overwrite a file in the sandbox worktree" },
  delete_file: { permissions: ["destructive"], scope: "sandbox", note: "delete a file in the sandbox worktree (recoverable: the developer tree is untouched)" },
  run_tests: { permissions: [], scope: "sandbox", note: "run an allowlisted command; permissions are derived from the argv (permissionsForCommand)" },
};
/** What each role is GRANTED. A tool needing anything else is denied for that role even if the allowlist were wrong. */
export const ROLE_GRANTS: Record<string, readonly Permission[]> = {
  investigator: ["read"], planner: ["read"], security: ["read"],
  implementer: ["read", "create", "modify", "destructive"],
  tester: ["read", "test", "build"],
};

/** MCP tools (src/commands/mcp.ts). Every tool the server lists must appear here — a test enforces it. */
export const MCP_TOOLS: Record<string, Declaration> = {
  aether_resurrect: { permissions: ["read"], scope: "workspace", note: "read COFFIN.md" },
  aether_sweep: { permissions: ["read"], scope: "workspace", note: "dead-code analysis" },
  aether_whisper: { permissions: ["read"], scope: "workspace", note: "explain an error (the AI layer, if configured, sees redacted text only)" },
  aether_oath: { permissions: ["read"], scope: "workspace", note: "validate a commit message; never commits" },
  aether_context: { permissions: ["read"], scope: "workspace", note: "codebase intelligence" },
  aether_git_status: { permissions: ["read"], scope: "workspace", note: "git status" },
  aether_run_status: { permissions: ["read"], scope: "workspace", note: "status of a run" },
  aether_runs: { permissions: ["read"], scope: "workspace", note: "list runs" },
  aether_approvals: { permissions: ["read"], scope: "workspace", note: "list approvals" },
  aether_coffin: { permissions: ["read", "create"], scope: "workspace", note: "writes COFFIN.md and .aether/ (new files only)" },
  aether_drift: { permissions: ["read"], scope: "workspace", extra: (a) => (a.fix === true ? ["modify"] : []), note: "with fix=true writes/overwrites .env.example" },
  aether_exorcise: { permissions: ["read"], scope: "workspace", extra: (a) => (a.online === true ? ["network"] : []), note: "with online=true queries the npm registry" },
  aether_git_stage: { permissions: ["git.stage"], scope: "workspace", note: "stage files (secret-class files refused)" },
  aether_git_unstage: { permissions: ["git.stage"], scope: "workspace", note: "unstage; work tree untouched" },
  aether_git_branch: { permissions: ["git.branch"], scope: "workspace", note: "create/switch a branch; never discards work" },
  aether_git_commit: { permissions: ["read"], scope: "workspace", extra: (a) => (typeof a.message === "string" && a.message.trim() ? ["git.commit"] : []), note: "suggestions without a message; with one it returns pending_approval" },
  aether_git_push: { permissions: ["git.push", "network"], scope: "remote", note: "returns pending_approval; never forced" },
  aether_run_start: { permissions: ["read", "create", "modify", "test", "build"], scope: "sandbox", note: "autonomous run in an isolated worktree; the developer tree changes only through an approved apply" },
  aether_approve: { permissions: ["read"], scope: "workspace", humanGate: true, note: "decides a pending approval — the human gate; never auto-approved" },
};

const NPM_INSTALL = new Set(["install", "i", "add", "ci", "update", "up", "upgrade", "exec", "dlx", "create", "init", "x", "link", "rebuild", "publish", "pack"]);
/** Permissions a sandbox command needs, derived from its argv. Unknown programs count as `build` AND are approve-class in the command policy. */
export function permissionsForCommand(argv: string[]): Permission[] {
  if (!Array.isArray(argv) || !argv.length) return ["privileged"];
  const name = String(argv[0]).toLowerCase().replace(/\.(exe|cmd|bat)$/, ""); const rest = argv.slice(1);
  if (["sudo", "su", "doas", "chmod", "chown", "mount", "dd"].includes(name)) return ["privileged"];
  if (name === "git") {
    const sub = rest[0] ?? "";
    if (classifyGit(rest).class === "deny") return ["privileged"];
    if (["add", "restore", "rm"].includes(sub)) return ["git.stage"];
    if (["switch", "branch"].includes(sub)) return sub === "branch" && !rest.slice(1).some((a) => !a.startsWith("-")) ? ["read"] : ["git.branch"];
    if (sub === "commit") return ["git.commit"];
    if (sub === "push") return ["git.push", "network"];
    if (sub === "fetch" || sub === "ls-remote") return ["network"];
    if (sub === "apply") return ["modify"];
    return ["read"];
  }
  if (["npm", "yarn", "pnpm"].includes(name)) {
    const sub = rest[0] ?? "";
    if (sub === "test" || sub === "t") return ["test"];
    if (sub === "run" || (name !== "npm" && sub)) { const script = sub === "run" ? rest[1] ?? "" : sub; if (/^(build|typecheck|check|compile)/.test(script)) return ["build"]; if (/^(test|lint|t$)/.test(script)) return ["test"]; }
    return NPM_INSTALL.has(sub) || !sub ? ["install", "network"] : ["install", "network"];
  }
  if (name === "npx") return ["install", "network"];
  if (name === "node") return ["test"];
  if (name === "tsc") return ["build"];
  if (name === "pytest") return ["test"];
  if (name === "python" || name === "python3") return rest[0] === "-m" && ["pytest", "unittest"].includes(rest[1]) ? ["test"] : ["test"];
  if (name === "go") return rest[0] === "test" ? ["test"] : ["build", "vet", "fmt"].includes(rest[0] ?? "") ? ["build"] : ["install", "network"];
  if (name === "cargo") return rest[0] === "test" ? ["test"] : ["build", "check"].includes(rest[0] ?? "") ? ["build"] : ["install", "network"];
  return ["build"];
}

export interface AuthRequest {
  /** Agent identity: "implementer", "mcp-client", "dashboard", "cli" … recorded in the audit log. */
  actor: string;
  tool: string;
  permissions: Permission[];
  scope: Scope;
  target?: string;
  /** Is an OS jail verified active for this execution? Repository code only runs unapproved inside one. */
  jailActive?: boolean;
  /** For autonomous roles: the permissions the role holds. A needed permission outside it is denied. */
  roleGrants?: readonly Permission[];
}
export interface Verdict { decision: "allow" | "approve" | "deny"; reasons: string[]; permissions: Permission[] }

export function authorize(req: AuthRequest, o: { grants?: Grants; audit?: AuditLog } = {}): Verdict {
  const grants = o.grants ?? Grants.fromEnv();
  const reasons: string[] = []; let decision: Verdict["decision"] = "allow";
  const raise = (d: Verdict["decision"], why: string): void => { reasons.push(why); if (d === "deny" || (d === "approve" && decision === "allow")) decision = d; };
  for (const p of req.permissions) {
    if (p === "privileged") { raise("deny", "privileged commands are never allowed"); continue; }
    if (p === "deploy") { raise("deny", "deployment is not a capability AETHER has"); continue; }
    if (req.roleGrants && !req.roleGrants.includes(p)) { raise("deny", `role ${req.actor} is not granted "${p}"`); continue; }
    if (p === "read") continue;
    if (p === "git.stage" || p === "git.branch") continue;
    if (p === "git.commit" || p === "git.push") { raise("approve", `${p} is always a human decision`); continue; }
    if (p === "destructive") { if (req.scope === "sandbox") continue; raise("approve", "destructive action outside the sandbox"); continue; }
    if (p === "create") { continue; } // new files: sandbox, or AETHER's own artifacts in the workspace
    if (p === "modify") { if (req.scope === "sandbox" || grants.has("modify")) continue; raise("approve", "modifies existing files in your workspace"); continue; }
    if (p === "test" || p === "build") {
      if (req.jailActive || grants.has(p)) continue;
      raise("approve", `${p} runs repository-defined code and no OS jail is active to contain it`); continue;
    }
    if (p === "install") { if (grants.has("install")) continue; raise("approve", "dependency installation is not pre-authorized"); continue; }
    if (p === "network") { if (grants.has("network")) continue; raise("approve", "external network access is not pre-authorized"); continue; }
  }
  const v: Verdict = { decision, reasons, permissions: req.permissions };
  o.audit?.append("permission.decision", { actor: req.actor, tool: req.tool, permissions: req.permissions, scope: req.scope, target: req.target, jailActive: req.jailActive, decision, reasons });
  return v;
}

/** Every permission a declared tool needs for these arguments. */
export function declaredPermissions(decl: Declaration, args: Record<string, unknown> = {}): Permission[] { return [...new Set([...decl.permissions, ...(decl.extra?.(args) ?? [])])]; }
