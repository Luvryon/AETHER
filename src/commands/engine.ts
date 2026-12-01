import * as fs from "fs";
import * as path from "path";
import { Command } from "commander";
import { theme, header, ok, warn, fail, note, step, rule, type ExitCode } from "../lib/ui";
import { gitRun } from "../lib/git";
import { defaultProvider } from "../engine/provider";
import { ApprovalGateway } from "../engine/approval";
import { cleanOrphans, listSandboxes, markInterruptedRuns } from "../engine/recovery";
import { ProjectContext } from "../engine/context";
import { buildIntelligence } from "../engine/knowledge";
import { validateEdits, type Edit } from "../engine/agents";
import { runTask, listRuns, loadRun, applySavedRun, revertSavedRun, revertBinding, renderReportMarkdown, runsDir, type RunReport, parseJailMode } from "../engine/runner";
import { loadMemory, strategyScores } from "../engine/memory";
import { ReadlinePrompter } from "../lib/prompt";
import { extractJson } from "../services/ai";

const tty = (): boolean => !!process.stdin.isTTY && !!process.stdout.isTTY;
const repoRoot = (cwd = process.cwd()): string | null => { const r = gitRun(["rev-parse", "--show-toplevel"], { cwd, readOnly: true }); return r.ok ? r.stdout.trim() : null; };
const AGENT_ICON: Record<string, string> = { investigator: "🔎", planner: "🗺 ", implementer: "🔨", tester: "🧪", security: "🛡 ", engine: "⚙ " };

export async function runEngine(request: string, o: { maxRepairs?: number; patch?: string; includeWorkingChanges?: boolean; osJail?: string; yesApply?: boolean; noApply?: boolean; json?: boolean; report?: string }): Promise<ExitCode> {
  const jailMode = o.osJail === undefined ? undefined : parseJailMode(o.osJail);
  if (o.osJail !== undefined && !jailMode) { fail("--os-jail must be auto, require or off."); return 1; }
  const root = repoRoot(); if (!root) { fail("Not inside a git repository (the sandbox is built on git worktrees)."); return 1; }
  let edits: Edit[] | undefined;
  if (o.patch) {
    try { const txt = fs.readFileSync(o.patch, "utf-8"); if (txt.length > 2_000_000) throw new Error("patch file is larger than 2 MB"); const v = validateEdits(JSON.parse(txt)); if (!v) throw new Error('expected {"edits":[{"path","action":"write|replace|delete",…}]}'); edits = v.edits; }
    catch (e) { fail(`--patch: ${e instanceof Error ? e.message : String(e)}`); return 1; }
  }
  if (!o.json) { header("⚙", "AETHER · AUTONOMOUS RUN", "Investigate → plan → execute → test → correct → verify", theme.brand); note(`Workspace: ${root}`); }
  const provider = defaultProvider(); const prompter = tty() && !o.yesApply && !o.json ? new ReadlinePrompter() : undefined;
  const gateway = new ApprovalGateway({ yes: o.yesApply, waitMs: 0, decider: prompter ? async (r) => { console.log(); console.log(theme.warn.bold(`  ▲ Approval needed — ${r.summary}`)); r.preview.split("\n").forEach((l) => console.log(theme.dim("    " + l))); return prompter.confirm("Approve?", false); } : undefined });
  try {
    const rep = await runTask({ root, request, provider, gateway, maxRepairs: o.maxRepairs, edits, includeWorkingChanges: o.includeWorkingChanges, osJail: jailMode ?? undefined, requestApply: !o.noApply,
      onEvent: o.json ? undefined : (e) => { if (e.type === "tool" || e.type === "phase" && e.agent === "engine") return; const c = e.type === "violation" || e.type === "tool_error" ? theme.bad : e.type === "result" ? theme.ok : theme.dim; console.log(`  ${AGENT_ICON[e.agent] ?? ""} ${theme.dim(e.agent.padEnd(12))} ${c(e.message)}`); } });
    if (o.report) { fs.writeFileSync(o.report, renderReportMarkdown(rep)); }
    if (o.json) { console.log(JSON.stringify(rep, null, 2)); return rep.status === "verified" ? 0 : 1; }
    console.log(); printSummary(rep, root);
    if (o.report) note(`Report written to ${o.report}`);
    return rep.status === "verified" ? 0 : 1;
  } finally { prompter?.close(); }
}

function printSummary(r: RunReport, root: string): void {
  const col = r.status === "verified" ? theme.ok : r.status === "failed" || r.status === "error" || r.status === "blocked" ? theme.bad : theme.warn;
  console.log(`  ${col.bold(r.status.toUpperCase())}  ${r.statusReason}`);
  if (r.baseline) note(`Baseline : ${r.baseline.noTests ? "no tests" : r.baseline.ok ? "green" : "already failing"}   Attempts: ${r.attempts.length}   Final: ${r.final ? (r.final.ok ? "green" : r.final.noTests ? "no tests" : "failing") : "—"}`);
  if (r.filesChanged.length) { console.log(); r.diffStat.split("\n").forEach((l) => note(l)); }
  r.findings.forEach((f) => (f.severity === "high" ? fail : warn)(`${f.severity} ${f.rule} — ${f.file}${f.line ? ":" + f.line : ""}`));
  if (r.apply.state === "applied") ok(`Applied to your working tree: ${r.apply.detail}`);
  else if (r.apply.state === "pending") warn(`Patch NOT applied. ${r.apply.detail}`);
  else if (r.apply.state === "declined" || r.apply.state === "refused") warn(`Patch not applied (${r.apply.state}${r.apply.detail ? `: ${r.apply.detail}` : ""}).`);
  r.nextSteps.forEach((n) => step(n));
  note(`Isolation: ${r.isolation?.level ?? "n/a"} (${r.isolation?.jail?.active ? "OS jail active: no network, no host PIDs, read-only FS outside the workspace; not a container/VM" : "OS jail NOT active"})   Audit: ${path.relative(root, r.audit.file)} (${r.audit.records} records, chain ${r.audit.chainValid ? "valid" : "BROKEN"})`);
  note(`Full report: aether report ${r.runId}`);
  rule();
}

export const runCommand = new Command("run").description("⚙ Autonomous run: investigate, plan, edit in an isolated worktree, test, self-correct, verify, then ask before applying")
  .argument("<request...>", "the engineering problem, in plain English")
  .option("--max-repairs <n>", "repair attempts after the first (0-5)", (v) => Math.max(0, Math.min(5, parseInt(v, 10) || 0)), 3)
  .option("--patch <file>", "supply the edits yourself (JSON) instead of asking a model — works fully offline")
  .option("--include-working-changes", "start from your uncommitted changes (copied into the worktree; your files are only read)")
  .option("--os-jail <mode>", "OS jail for commands: auto (default, only if a live probe passes) | require (refuse to run without it) | off")
  .option("--yes-apply", "approve applying a VERIFIED patch to your working tree (explicit)").option("--no-apply", "never ask to apply; keep the patch only")
  .option("--json", "machine-readable report").option("--report <file>", "write the Markdown report to this file")
  .action(async (req: string[], o) => { process.exitCode = await runEngine(req.join(" "), o); });

export const applyCommand = new Command("apply").description("Apply the saved, verified patch of a run to your working tree (asks first)")
  .argument("<runId>").option("--yes", "approve (explicit)")
  .action(async (runId: string, o: { yes?: boolean }) => {
    const root = repoRoot(); if (!root) { fail("Not inside a git repository."); process.exitCode = 1; return; }
    const rep = loadRun(root, runId); if (!rep) { fail(`Unknown run ${runId} (see: aether runs).`); process.exitCode = 1; return; }
    if (rep.status !== "verified") { fail(`Run ${runId} is ${rep.status}, not verified: refusing to apply.`); process.exitCode = 1; return; }
    header("⚙", "AETHER · APPLY", `Run ${runId}`, theme.brand); rep.diffStat.split("\n").forEach((l) => note(l)); rep.findings.forEach((f) => warn(`${f.severity} ${f.rule} — ${f.file}`));
    let go = !!o.yes; if (!go && tty()) { const p = new ReadlinePrompter(); try { go = await p.confirm("Apply this patch to your working tree?", false); } finally { p.close(); } }
    if (!go) { warn(o.yes === undefined && !tty() ? "Approval required: re-run with --yes." : "Not applied."); process.exitCode = o.yes === undefined && !tty() ? 2 : 1; return; }
    // The human just said yes: record it as a real, bound approval (these exact patch bytes) that the executor must consume.
    const bind = revertBinding(root, runId); if (bind === null) { fail(`No saved patch for ${runId}.`); process.exitCode = 1; return; }
    const q = await new ApprovalGateway({ decider: () => true }).request({ kind: "apply.patch", summary: `apply ${runId}`, class: "approve", risk: rep.findings.length ? "high" : "medium", reasons: ["modifies your working tree"], target: rep.filesChanged.map((f) => f.path).join(", ") || runId, binding: bind, preview: rep.diffStat });
    const r = applySavedRun(root, runId, `apply.patch:${q.id}`); r.ok ? ok(`Applied ${r.files.length} file(s).`) : fail(r.error ?? "failed"); process.exitCode = r.ok ? 0 : 1;
  });

export const revertCommand = new Command("revert").description("Take back an applied run — only if you have not changed those files since (asks first)")
  .argument("<runId>").option("--yes", "approve (explicit)")
  .action(async (runId: string, o: { yes?: boolean }) => {
    const root = repoRoot(); if (!root) { fail("Not inside a git repository."); process.exitCode = 1; return; }
    const rep = loadRun(root, runId); if (!rep) { fail(`Unknown run ${runId}.`); process.exitCode = 1; return; }
    header("⚙", "AETHER · REVERT", `Run ${runId}`, theme.brand); note(`State: ${rep.apply.state}`); rep.diffStat.split("\n").forEach((l) => note(l));
    let go = !!o.yes; if (!go && tty()) { const p = new ReadlinePrompter(); try { go = await p.confirm("Reverse this patch in your working tree?", false); } finally { p.close(); } }
    if (!go) { warn(o.yes === undefined && !tty() ? "Approval required: re-run with --yes." : "Not reverted."); process.exitCode = o.yes === undefined && !tty() ? 2 : 1; return; }
    const bind = revertBinding(root, runId); if (bind === null) { fail(`No saved patch for ${runId}.`); process.exitCode = 1; return; }
    const q = await new ApprovalGateway({ decider: () => true }).request({ kind: "revert.patch", summary: `revert ${runId}`, class: "approve", risk: "medium", reasons: ["restores files AETHER changed"], target: rep.filesChanged.map((f) => f.path).join(", ") || runId, binding: bind, preview: rep.diffStat });
    const r = revertSavedRun(root, runId, `revert.patch:${q.id}`);
    if (r.ok) ok(`Reverted ${r.files.length} file(s).`); else { fail(r.error ?? "failed"); r.conflicts.forEach((c) => warn(`changed since: ${c}`)); }
    process.exitCode = r.ok ? 0 : 1;
  });

export const recoverCommand = new Command("recover").description("Clean up after a crashed run: remove ORPHANED AETHER sandboxes and mark interrupted runs (never touches your working tree)")
  .option("--dry-run", "only report").option("--json")
  .action((o: { dryRun?: boolean; json?: boolean }) => {
    const root = repoRoot(); if (!root) { fail("Not inside a git repository."); process.exitCode = 1; return; }
    const found = listSandboxes(root); const res = cleanOrphans(root, { dryRun: o.dryRun }); const interrupted = o.dryRun ? [] : markInterruptedRuns(root);
    if (o.json) { console.log(JSON.stringify({ sandboxes: found, removed: res.removed, kept: res.kept, interruptedRuns: interrupted }, null, 2)); return; }
    header("🧹", "AETHER · RECOVER", "Orphaned sandboxes and interrupted runs", theme.brand);
    note(`${found.length} AETHER sandbox(es) for this repository; ${found.filter((f) => f.orphan).length} orphaned`);
    res.removed.forEach((t) => ok(`${o.dryRun ? "would remove" : "removed"} ${t}`)); res.kept.forEach((k) => note(`kept ${k.tmp}: ${k.reason}`)); interrupted.forEach((r) => warn(`marked interrupted: ${r}`));
    note("Your working tree was not touched.");
  });

export const runsCommand = new Command("runs").description("List autonomous runs and adaptive-memory strategy scores").option("--json").action((o: { json?: boolean }) => {
  const root = repoRoot(); if (!root) { fail("Not inside a git repository."); process.exitCode = 1; return; }
  const runs = listRuns(root); const mem = loadMemory(root);
  if (o.json) { console.log(JSON.stringify({ runs, strategies: strategyScores(mem, 1), verifiedNotes: mem.entries.filter((e) => e.verified).length, unverifiedNotes: mem.entries.filter((e) => !e.verified).length }, null, 2)); return; }
  header("⚙", "AETHER · RUNS", "History and what has been learned (verified outcomes only)", theme.brand);
  if (!runs.length) note("No runs yet:  aether run \"<problem>\""); runs.slice(0, 20).forEach((r) => console.log(`  ${r.status === "verified" ? theme.ok("✔") : theme.bad("✖")} ${r.runId}  ${theme.dim(r.status.padEnd(17))} ${r.request.slice(0, 60)}`));
  const sc = strategyScores(mem, 1); if (sc.length) { console.log(); sc.forEach((s) => note(`strategy ${s.name}: ${s.successes}/${s.attempts} verified`)); }
  note(`memory: ${mem.entries.filter((e) => e.verified).length} verified note(s), ${mem.entries.filter((e) => !e.verified).length} unverified (never shown to a model)`);
});
export const reportCommand = new Command("report").description("Print the engineering report of a run").argument("<runId>").action((runId: string) => {
  const root = repoRoot(); const rep = root ? loadRun(root, runId) : null; if (!rep) { fail(`Unknown run ${runId}.`); process.exitCode = 1; return; }
  console.log(renderReportMarkdown(rep));
});

export const contextCommand = new Command("context").description("Codebase intelligence: structure, knowledge graph, symbols, git state, and files relevant to a question")
  .argument("[query...]", "what you are working on")
  .option("--json", "machine-readable")
  .option("--limit <n>", "files to return", (v) => Math.max(1, Math.min(20, parseInt(v, 10) || 8)), 8)
  .option("--impact <files>", "comma-separated relative paths for change-impact analysis")
  .action((q: string[], o: { json?: boolean; limit: number; impact?: string }) => {
    const root = repoRoot() ?? process.cwd();
    const { context: ctx, graph } = buildIntelligence(root);
    const query = q.join(" ");
    const hits = query ? graph.search(query, o.limit) : [];
    const impact = o.impact ? graph.impactOf(o.impact.split(",").map((s) => s.trim()).filter(Boolean)) : undefined;
    if (o.json) {
      console.log(JSON.stringify({ summary: ctx.summary, graph: graph.summary(), hits: hits.map((h) => ({ ...h })), impact }, null, 2));
      return;
    }
    header("🧭", "AETHER · CONTEXT", "What the code looks like (deterministic, offline)", theme.brand);
    const s = ctx.summary;
    const gs = graph.summary();
    note(`${s.fileCount} source files · ${s.symbolCount} symbols · ${s.importEdges} import edges · ${s.excludedSecretFiles} secret file(s) excluded`);
    note(`Knowledge graph: ${gs.nodeCount} nodes · ${gs.edgeCount} edges · ${gs.testLinks} test links · ${gs.unresolvedImports} unresolved imports`);
    note(`Languages: ${Object.entries(s.languages).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`);
    note(`Test commands: ${s.testCommands.map((c) => c.join(" ")).join(" · ") || "none detected"}`);
    if (s.git.isRepo) note(`Git: ${s.git.branch ?? "(detached)"} @ ${s.git.head?.slice(0, 8) ?? "—"} · ${s.git.dirtyFiles} changed file(s)`);
    if (query) {
      console.log();
      hits.forEach((h) => {
        console.log(`  ${theme.brand(h.rel)} ${theme.dim(`(${h.score.toFixed(1)})`)}`);
        note(`  ${h.reasons.slice(0, 3).join("; ")}`);
        if ((h as any).graphHints?.length) note(`  graph: ${(h as any).graphHints.join("; ")}`);
        h.snippet.slice(0, 2).forEach((sn) => note(`    ${sn.line}: ${sn.text}`));
      });
      if (!hits.length) warn("Nothing matched.");
    }
    if (impact) {
      console.log();
      note(`Impact (${impact.confidence}): direct ${impact.direct.length} · dependents ${impact.dependents.length} · indirect ${impact.indirect.length} · tests ${impact.relatedTests.length}`);
      impact.evidence.slice(0, 8).forEach((e) => note(`  · ${e}`));
      impact.notes.forEach((n) => note(n));
    }
  });
export const engineCommands = [runCommand, applyCommand, revertCommand, recoverCommand, runsCommand, reportCommand, contextCommand];
export { runsDir, extractJson };
