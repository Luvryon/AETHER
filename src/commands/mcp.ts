import { Command } from "commander";
import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";
import { spawnSync } from "child_process";
import { AetherService } from "../engine/service";
import { validateArgs, type Schema } from "../engine/schema";
import { redactSecrets } from "../core/redact";
import { MCP_TOOLS, authorize, declaredPermissions, Grants } from "../engine/permissions";
import { argvDigest } from "../engine/approval";

const MAX_LINE = 1_000_000; // a JSON-RPC frame larger than this is refused unparsed

/**
 * AETHER as a Model Context Protocol server (stdio, newline-delimited JSON-RPC 2.0).
 * Lets Kiro (IDE or CLI) call the rituals as tools: freeze the session, hunt dead code,
 * check config drift, translate an error — without the developer leaving the chat.
 *
 * Every tool shells out to this same CLI with an argv array (never a shell string).
 */

const VERSION = "1.0.0";
const CLI = fs.realpathSync(process.argv[1]);

/**
 * SECURITY: the caller is a model that may have read untrusted content. Every tool is confined to the workspace the server
 * was started in (or AETHER_MCP_ROOT); `cwd` and `path` arguments that resolve outside it are refused, symlinks included.
 */
const ROOT = fs.realpathSync(process.env.AETHER_MCP_ROOT || process.cwd());
function insideRoot(p: string): boolean { return p === ROOT || p.startsWith(ROOT + path.sep); }
function resolveCwd(raw: unknown): string | null {
  const want = typeof raw === "string" && raw ? path.resolve(ROOT, raw) : ROOT;
  let real: string;
  try { real = fs.realpathSync(want); } catch { return null; }
  return insideRoot(real) && fs.statSync(real).isDirectory() ? real : null;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  args: (a: Record<string, unknown>) => string[];
}

const cwdProp = { type: "string", description: "Project directory (defaults to the server's working directory)" };
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const TOOLS: Tool[] = [
  {
    name: "aether_coffin",
    description: "Freeze the developer's working context (branch, files, last-edited lines, git stash snapshot, summary) into COFFIN.md. Call this when the user is stopping work.",
    inputSchema: { type: "object", properties: { note: { type: "string", description: "What the user was working on" }, cwd: cwdProp }, required: ["note"] },
    args: (a) => ["coffin", "--", str(a.note) || "unspecified work"],
  },
  {
    name: "aether_resurrect",
    description: "Read the saved coffin: where the user stopped, what to do next, files in flight. Call this at the start of a session.",
    inputSchema: { type: "object", properties: { cwd: cwdProp } },
    args: () => ["resurrect"],
  },
  {
    name: "aether_sweep",
    description: "Find dead code: functions/classes with zero references and orphan files, with file:line and confidence.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Optional file or directory to report on" }, cwd: cwdProp } },
    args: (a) => (str(a.path) ? ["sweep", "--", str(a.path)] : ["sweep"]),
  },
  {
    name: "aether_drift",
    description: "Compare all .env files and the variables read in code; report variables missing from .env.example.",
    inputSchema: { type: "object", properties: { fix: { type: "boolean", description: "Also write a safe .env.example (secret values blanked)" }, cwd: cwdProp } },
    args: (a) => (a.fix === true ? ["drift", "--fix"] : ["drift"]),
  },
  {
    name: "aether_exorcise",
    description: "Find zombie (deprecated/abandoned) dependencies in package.json / requirements.txt and every place they are imported.",
    inputSchema: { type: "object", properties: { online: { type: "boolean", description: "Also query the npm registry" }, cwd: cwdProp } },
    args: (a) => (a.online === true ? ["exorcise", "--online"] : ["exorcise"]),
  },
  {
    name: "aether_whisper",
    description: "Translate a cryptic error message into a plain-language cause and fix.",
    inputSchema: { type: "object", properties: { error: { type: "string", description: "The exact error text" } }, required: ["error"] },
    args: (a) => ["whisper", "--", str(a.error)],
  },
  {
    name: "aether_oath",
    description: "Judge a commit message (validate only, never commits). Returns whether it is acceptable and three better alternatives if not.",
    inputSchema: { type: "object", properties: { message: { type: "string" }, cwd: cwdProp }, required: ["message"] },
    args: (a) => ["oath", "--no-commit", "--", str(a.message)],
  },
];

/** Strict schemas for the legacy CLI-backed tools (same validator and rules as the engine tools: unknown keys are errors, strings are bounded). */
const LEGACY_SCHEMAS: Record<string, Schema> = {
  aether_coffin: { type: "object", properties: { note: { type: "string", maxLength: 1000 }, cwd: { type: "string", maxLength: 500 } }, required: ["note"], additionalProperties: false },
  aether_resurrect: { type: "object", properties: { cwd: { type: "string", maxLength: 500 } }, additionalProperties: false },
  aether_sweep: { type: "object", properties: { path: { type: "string", maxLength: 500 }, cwd: { type: "string", maxLength: 500 } }, additionalProperties: false },
  aether_drift: { type: "object", properties: { fix: { type: "boolean" }, cwd: { type: "string", maxLength: 500 } }, additionalProperties: false },
  aether_exorcise: { type: "object", properties: { online: { type: "boolean" }, cwd: { type: "string", maxLength: 500 } }, additionalProperties: false },
  aether_whisper: { type: "object", properties: { error: { type: "string", maxLength: 8000 }, cwd: { type: "string", maxLength: 500 } }, required: ["error"], additionalProperties: false },
  aether_oath: { type: "object", properties: { message: { type: "string", maxLength: 2000 }, cwd: { type: "string", maxLength: 500 } }, required: ["message"], additionalProperties: false },
};

function execTool(tool: Tool, a: Record<string, unknown>, cwd: string): { text: string; isError: boolean } {
  const r = spawnSync(process.execPath, [CLI, ...tool.args(a)], {
    cwd,
    encoding: "utf-8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    input: "",
  });
  if (r.error) return { text: `Failed to run AETHER: ${r.error.message}`, isError: true };
  const text = `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, "").trim();
  return { text: redactSecrets(text) || "(no output)", isError: false };
}

/** Validates, authorizes (permission model), and either runs the tool or turns it into a pending approval. The model's instructions play no part. */
async function runTool(tool: Tool, a: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const bad = validateArgs(LEGACY_SCHEMAS[tool.name], a); if (bad) return { text: `Invalid arguments for ${tool.name}: ${bad}`, isError: true };
  const cwd = resolveCwd(a.cwd);
  if (!cwd) return { text: `Refused: cwd must be an existing directory inside the MCP workspace (${ROOT}).`, isError: true };
  if (str(a.path)) { const p = path.resolve(cwd, str(a.path)); let real = p; try { real = fs.realpathSync(p); } catch { /* may not exist */ } if (!insideRoot(p) || !insideRoot(real)) return { text: "Refused: path is outside the MCP workspace.", isError: true }; }
  const decl = MCP_TOOLS[tool.name];
  if (!decl) return { text: `Refused: ${tool.name} has no permission declaration.`, isError: true };
  const svc = serviceFor(cwd); if (!svc) return { text: "Refused: workspace unavailable.", isError: true };
  const perms = declaredPermissions(decl, a);
  const v = authorize({ actor: "mcp-client", tool: tool.name, permissions: perms, scope: decl.scope, target: cwd }, { grants: Grants.fromEnv(), audit: svc.audit });
  if (v.decision === "deny") return { text: `Refused: ${v.reasons.join("; ")}`, isError: true };
  if (v.decision === "approve") {
    const argv = tool.args(a);
    const req = await svc.gateway.defer({ kind: "mcp.tool", summary: `${tool.name} (${perms.join(", ")})`, class: "approve", risk: perms.includes("network") ? "medium" : "medium", reasons: v.reasons, target: `${path.relative(ROOT, cwd) || "."} (${argv[0]})`, consequences: `${decl.note}. Runs in ${cwd} with your user's privileges.`, binding: argvDigest([tool.name, cwd, ...argv]), preview: `aether ${argv.map((x) => (/^[\w./:@=-]+$/.test(x) ? x : JSON.stringify(x))).join(" ")}\n(cwd ${cwd})` }, async () => execTool(tool, a, cwd));
    return { text: redactSecrets(JSON.stringify({ status: "pending_approval", approvalId: req.id, preview: req.preview, needs: perms }, null, 2)) + "\n\nNOT DONE YET: show the preview above to the user. Only after they confirm, call aether_approve with this approvalId.", isError: false };
  }
  return execTool(tool, a, cwd);
}


// ─── Engine tools (in-process, shared AetherService) ────────────────────────────
// Read tools are safe to auto-approve in Kiro. Mutating tools return `pending_approval` and NEVER act on their own:
// the human sees the preview, and `aether_approve` (never auto-approved) completes it.
const services = new Map<string, AetherService>();
function serviceFor(raw: unknown): AetherService | null {
  const cwd = resolveCwd(raw); if (!cwd) return null;
  let s = services.get(cwd); if (!s) { s = new AetherService(cwd); services.set(cwd, s); }
  return s;
}
const S = (props: Record<string, unknown>, required: string[] = []): Schema => ({ type: "object", properties: { ...props, cwd: cwdProp }, required, additionalProperties: false } as Schema);
const pathsProp = { type: "array", items: { type: "string", maxLength: 500 }, maxItems: 200, description: "Files or directories relative to the repository root" };

interface EngineTool { name: string; description: string; inputSchema: Schema; run: (svc: AetherService, a: Record<string, unknown>) => Promise<unknown> }
const ENGINE_TOOLS: EngineTool[] = [
  { name: "aether_context", description: "Codebase intelligence (read-only, offline): structure, import graph, symbols, test commands, git summary, and the files most relevant to a question.", inputSchema: S({ query: { type: "string", maxLength: 500 }, limit: { type: "integer", minimum: 1, maximum: 20 } }), run: async (v, a) => v.context(str(a.query) || undefined, typeof a.limit === "number" ? a.limit : 8) },
  { name: "aether_git_status", description: "OATH: branch, staged/unstaged/untracked/deleted/conflicted files, remotes (credentials stripped), upstream, ahead/behind. Read-only.", inputSchema: S({}), run: (v) => v.gitStatus() },
  { name: "aether_git_stage", description: "OATH: stage files (paths, or all=true). Secret-class files (.env, keys, credentials) are REFUSED here; only a human can approve those in the terminal.", inputSchema: S({ paths: pathsProp, all: { type: "boolean" } }), run: async (v, a) => { if (!a.all && !(Array.isArray(a.paths) && a.paths.length)) return { ok: false, error: "Pass paths: [...] or all: true." }; return v.gitStage({ paths: a.paths as string[] | undefined, all: a.all === true }); } },
  { name: "aether_git_unstage", description: "OATH: remove files from the index. The working tree is untouched.", inputSchema: S({ paths: pathsProp }, ["paths"]), run: (v, a) => v.gitUnstage(a.paths as string[]) },
  { name: "aether_git_branch", description: "OATH: create, switch, or create-and-switch a branch. Names are validated; a switch that would overwrite uncommitted work is refused (nothing is ever discarded).", inputSchema: S({ name: { type: "string", minLength: 1, maxLength: 200 }, mode: { type: "string", enum: ["create", "switch", "create-switch"] } }, ["name"]), run: (v, a) => v.gitBranch({ name: str(a.name), mode: (str(a.mode) || "create") as "create" | "switch" | "create-switch" }) },
  { name: "aether_git_commit", description: "OATH: without `message`, returns suggested Conventional-Commit messages for the staged diff. With `message`, validates it and returns status=pending_approval — NOTHING is committed until a human approves via aether_approve. Show the returned preview to the user first.", inputSchema: S({ message: { type: "string", maxLength: 2000 }, strict: { type: "boolean" } }), run: (v, a) => v.gitCommit({ message: str(a.message) || undefined, strict: typeof a.strict === "boolean" ? a.strict : undefined }) },
  { name: "aether_git_push", description: "OATH: plan a push of the branch to a configured remote NAME (never a URL, never forced). Returns status=pending_approval; NOTHING is pushed until a human approves via aether_approve. Show the preview to the user first.", inputSchema: S({ remote: { type: "string", maxLength: 100 }, branch: { type: "string", maxLength: 200 }, set_upstream: { type: "boolean" } }), run: (v, a) => v.gitPush({ remote: str(a.remote) || undefined, branch: str(a.branch) || undefined, setUpstream: typeof a.set_upstream === "boolean" ? a.set_upstream : undefined }) },
  { name: "aether_run_start", description: "Start an autonomous engineering run: investigate → plan → edit in an isolated git worktree → test → self-correct (bounded) → verify → security review. The developer's tree is NOT modified; applying the verified patch needs human approval. Needs a model provider (or `edits`). Returns a run_id; poll with aether_run_status.", inputSchema: S({ request: { type: "string", minLength: 3, maxLength: 4000 }, max_repairs: { type: "integer", minimum: 0, maximum: 5 }, include_working_changes: { type: "boolean" }, edits: { type: "object" } }, ["request"]), run: async (v, a) => v.startRun({ request: str(a.request), maxRepairs: typeof a.max_repairs === "number" ? a.max_repairs : undefined, includeWorkingChanges: a.include_working_changes === true, edits: a.edits }) },
  { name: "aether_run_status", description: "Status of an autonomous run: phase, plan steps, recent agent events, attempts, test results, security findings, and pending approvals.", inputSchema: S({ run_id: { type: "string", minLength: 4, maxLength: 60 } }, ["run_id"]), run: async (v, a) => { const r = v.getRun(str(a.run_id)); if (!r) return { error: "Unknown run_id." }; const rr = r as Partial<import("../engine/runner").RunReport>; return { runId: r.runId, status: r.status, statusReason: rr.statusReason, phase: rr.phase, plan: rr.plan?.steps?.map((s) => ({ id: s.id, title: s.title, role: s.role, status: s.status })), attempts: rr.attempts?.map((x) => ({ n: x.n, kind: x.kind, applied: x.applied, tests: x.suite?.ok, failureClass: x.failureClass })), baseline: rr.baseline?.ok, final: rr.final?.ok, regressions: rr.regressions, findings: rr.findings, filesChanged: rr.filesChanged, apply: rr.apply, recentEvents: (rr.events ?? []).slice(-15).map((e) => ({ agent: e.agent, type: e.type, message: e.message })), pendingApprovals: v.approvals("pending"), next: rr.apply?.state === "pending" ? "Show the user the diff and approval preview, then call aether_approve." : undefined }; } },
  { name: "aether_runs", description: "List autonomous runs (newest first) and adaptive-memory strategy scores (verified outcomes only).", inputSchema: S({}), run: async (v) => ({ runs: v.runs().slice(0, 20), memory: v.memory() }) },
  { name: "aether_approvals", description: "List pending approvals (commit, push, apply-patch, command execution) with their exact previews.", inputSchema: S({}), run: async (v) => ({ pending: v.approvals("pending") }) },
  { name: "aether_approve", description: "Approve or deny a pending approval by id. ONLY call this after the user has seen the preview and said yes. Approving a push publishes to a remote; approving apply-patch modifies the working tree.", inputSchema: S({ id: { type: "string", minLength: 4, maxLength: 40 }, decision: { type: "string", enum: ["approve", "deny"] } }, ["id", "decision"]), run: async (v, a) => v.decide(str(a.id), a.decision === "approve", "mcp") },
];

/** Every response is redacted before it leaves the process; errors are actionable, never stack traces. */
async function runEngineTool(tool: EngineTool, a: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const bad = validateArgs(tool.inputSchema, a); if (bad) return { text: `Invalid arguments for ${tool.name}: ${bad}`, isError: true };
  const decl = MCP_TOOLS[tool.name]; if (!decl) return { text: `Refused: ${tool.name} has no permission declaration.`, isError: true };
  let svc = serviceFor(a.cwd);
  if (tool.name === "aether_approve") { svc = [...services.values()].find((x) => x.gateway.get(str(a.id))) ?? serviceFor(a.cwd); }
  if (!svc) return { text: `Refused: cwd must be an existing directory inside the MCP workspace (${ROOT}).`, isError: true };
  const verdict = authorize({ actor: "mcp-client", tool: tool.name, permissions: declaredPermissions(decl, a), scope: decl.scope, target: svc.root }, { grants: Grants.fromEnv(), audit: svc.audit });
  if (verdict.decision === "deny") return { text: `Refused: ${verdict.reasons.join("; ")}`, isError: true };
  try {
    const out = await tool.run(svc, a);
    const isErr = !!out && typeof out === "object" && (("ok" in out && (out as { ok: unknown }).ok === false) || "error" in out && !!(out as { error?: unknown }).error && !("approval" in out));
    const status = (out as { status?: string } | null)?.status;
    const hint = status === "pending_approval" ? "\n\nNOT DONE YET: show the preview above to the user. Only after they confirm, call aether_approve with this approvalId." : "";
    return { text: redactSecrets(JSON.stringify(out, null, 2)) + hint, isError: isErr || status === "blocked" };
  } catch (e) { return { text: `Error: ${redactSecrets(e instanceof Error ? e.message : String(e))}`, isError: true }; }
}

type Req = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

async function handle(req: Req): Promise<unknown | undefined> {
  const { id, method, params = {} } = req;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  const isNotification = id === undefined;

  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "aether", version: VERSION },
        instructions: "AETHER for developers. Use aether_resurrect at the start of a session and aether_coffin when the user stops. Git (OATH) and autonomous-run tools never commit, push or modify the working tree on their own: they return status=pending_approval with a preview. Show that preview to the user and call aether_approve only after they confirm.",
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: [...TOOLS, ...ENGINE_TOOLS].map(({ name, description, inputSchema }) => ({ name, description, inputSchema: { ...inputSchema, additionalProperties: false, properties: { ...inputSchema.properties, cwd: cwdProp } } })) });
    case "tools/call": {
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (typeof args !== "object" || Array.isArray(args)) return err(-32602, "arguments must be an object");
      const et = ENGINE_TOOLS.find((t) => t.name === params.name);
      if (et) { const out = await runEngineTool(et, args); return ok({ content: [{ type: "text", text: out.text }], isError: out.isError }); }
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return err(-32602, `Unknown tool: ${String(params.name)}`);
      const out = await runTool(tool, args);
      return ok({ content: [{ type: "text", text: out.text }], isError: out.isError });
    }
    default:
      if (isNotification || (method ?? "").startsWith("notifications/")) return undefined;
      return err(-32601, `Method not found: ${method}`);
  }
}

export const MCP_DECLARED_TOOLS = (): string[] => [...TOOLS, ...ENGINE_TOOLS].map((t) => t.name);

export function runMcp(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue: Promise<void> = Promise.resolve(); // requests are answered in order; a slow tool never reorders replies
  const send = (o: unknown): void => { process.stdout.write(JSON.stringify(o) + "\n"); };
  rl.on("line", (line) => {
    if (!line.trim()) return;
    if (line.length > MAX_LINE) { send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Request larger than ${MAX_LINE} bytes was refused` } }); return; }
    queue = queue.then(async () => {
      let req: Req;
      try { req = JSON.parse(line) as Req; }
      catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
      if (!req || typeof req !== "object" || Array.isArray(req)) { send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }); return; }
      try { const res = await handle(req); if (res !== undefined) send(res); }
      catch (e) { send({ jsonrpc: "2.0", id: req.id ?? null, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } }); }
    });
  });
  return new Promise((resolve) => rl.on("close", () => { void queue.then(() => resolve()); }));
}

export const mcpCommand = new Command("mcp")
  .description("🔌 Run AETHER as an MCP server (stdio) so Kiro can call the rituals as tools")
  .action(async () => {
    await runMcp();
  });
