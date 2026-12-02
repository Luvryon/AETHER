import { Command } from "commander";
import { theme, header, ok, warn, fail, note, step, rule, type ExitCode } from "../lib/ui";
import { defaultProvider } from "../engine/provider";
import { ApprovalGateway, argvDigest, type ApprovalRequest } from "../engine/approval";
import { openRepo, NotARepo, type Repo } from "../engine/git/repo";
import { PolicyDenied } from "../engine/git/exec";
import { getStatus, describeStatus } from "../engine/git/status";
import { planAdd, executeAdd, planUnstage, executeUnstage, reviewStaged, type AddPlan } from "../engine/git/stage";
import { planBranch, executeBranch, type BranchMode } from "../engine/git/branch";
import { analyzeStaged, planCommit, executeCommit, renderCommitPreview, loadOathConfig } from "../engine/git/commit";
import { planPush, executePush, renderPushPreview, fetchRemote, pushBinding } from "../engine/git/push";
import { ship, type ShipReport } from "../engine/git/ship";
import { guided, type Out } from "../engine/git/guided";
import { stageInteractive } from "../engine/git/interactive";
import { ReadlinePrompter } from "../lib/prompt";

const tty = (): boolean => !!process.stdin.isTTY && !!process.stdout.isTTY;

/** `--yes` is the human's explicit pre-approval. Without it: a TTY asks, a pipe leaves the request pending (exit code 2). Never auto-approves deny-class work. */
function makeGateway(repo: Repo, yes: boolean | undefined, prompter?: ReadlinePrompter): ApprovalGateway {
  if (yes) return new ApprovalGateway({ audit: repo.audit, yes: true });
  if (prompter) return new ApprovalGateway({ audit: repo.audit, decider: async (r: ApprovalRequest) => { console.log(); console.log(theme.warn.bold(`  ▲ Approval needed — ${r.summary}`)); r.preview.split("\n").forEach((l) => console.log(theme.dim("    " + l))); return prompter.confirm(`Approve this ${r.kind.replace("git.", "")}?`, false); } });
  return new ApprovalGateway({ audit: repo.audit, waitMs: 0 });
}

function open(): Repo | null {
  try { return openRepo(process.cwd()); }
  catch (e) { if (e instanceof NotARepo) { fail("Not inside a git repository."); return null; } throw e; }
}
async function guard(fn: (repo: Repo) => Promise<ExitCode> | ExitCode): Promise<ExitCode> {
  const repo = open(); if (!repo) return 1;
  try { return await fn(repo); }
  catch (e) { if (e instanceof PolicyDenied) { fail(e.message); return 1; } throw e; }
}
const pendingHint = (r: ApprovalRequest): void => { warn(`Approval required (${r.kind}). Nothing was executed.`); note("Re-run with --yes to approve explicitly, or run in a terminal to be asked."); };

// ── rendering ────────────────────────────────────────────────────────────────
function printStatus(repo: Repo): void {
  const s = getStatus(repo);
  describeStatus(s).forEach((l, i) => (i === 0 ? console.log(`  ${theme.brand.bold(l)}`) : /conflict|in progress|none configured|No upstream/i.test(l) ? warn(l) : note(l)));
  const list = (title: string, items: string[], color: (x: string) => string): void => { if (items.length) { console.log(`\n  ${color(title)}`); items.forEach((i) => console.log(`     ${i}`)); } };
  list(`Staged (${s.staged.length})`, s.staged.map((e) => `${theme.ok(e.label.padEnd(10))} ${e.path}${e.origPath ? theme.dim(` ← ${e.origPath}`) : ""}`), theme.ok);
  list(`Not staged (${s.unstaged.length})`, s.unstaged.map((e) => `${theme.warn(e.label.padEnd(10))} ${e.path}`), theme.warn);
  list(`Untracked (${s.untracked.length})`, s.untracked, theme.info);
  list(`Conflicts (${s.conflicts.length})`, s.conflicts, theme.bad);
  console.log();
}
function printAddPlan(p: AddPlan): void {
  p.files.forEach((f) => console.log(`     ${f.sensitive ? theme.bad("⚠") : theme.ok("+")} ${f.path}${f.sensitive ? theme.bad(`  (${f.sensitive})`) : ""}`));
  p.warnings.forEach(warn);
  if (p.oversized.length) {
    p.oversized.forEach((o) => warn(`Oversized: ${o}`));
    note("To stage anyway:  aether oath add --allow-oversize");
  }
}
function printReport(r: ShipReport): void {
  const icon: Record<string, string> = { done: theme.ok("✔"), skipped: theme.dim("–"), planned: theme.info("◦"), blocked: theme.bad("✖"), pending_approval: theme.warn("▲"), denied: theme.bad("✖") };
  r.steps.forEach((s) => console.log(`  ${icon[s.status] ?? "?"} ${s.name.padEnd(8)} ${theme.dim(s.status.padEnd(17))} ${s.detail}`));
  console.log();
}
const exitFor = (r: ShipReport): ExitCode => (r.ok ? 0 : r.pendingApprovals.length ? 2 : 1);
const cliOut: Out = { heading: (s) => { console.log(); console.log(theme.brand.bold(`  ${s}`)); }, info: (s) => note(s), ok, warn, fail, code: (s) => console.log(theme.dim("    " + s)) };

// ── commands ─────────────────────────────────────────────────────────────────
export async function runStatus(json = false): Promise<ExitCode> {
  return guard((repo) => { if (json) { console.log(JSON.stringify(getStatus(repo), null, 2)); return 0; } header("🩸", "OATH · STATUS", "What the working tree holds", theme.ok); printStatus(repo); return 0; });
}

export async function runGuided(): Promise<ExitCode> {
  return guard(async (repo) => {
    header("🩸", "OATH · GUIDED WORKFLOW", "Inspect → stage → review → branch → commit → push (every step skippable)", theme.ok);
    const p = new ReadlinePrompter();
    try {
      const r = await guided(repo, { provider: defaultProvider(), gateway: makeGateway(repo, false, p), prompter: p, out: cliOut });
      console.log(); printReport(r); return exitFor(r);
    } finally { p.close(); }
  });
}

export const statusCmd = new Command("status").description("Branch, staged/unstaged/untracked files, remotes, upstream, ahead/behind").option("--json", "machine-readable output").action(async (o: { json?: boolean }) => { process.exitCode = await runStatus(o.json); });

const addCmd = new Command("add").description("Stage files (never secrets without explicit approval)")
  .argument("[paths...]", "files or directories (relative to here); '.' for everything")
  .option("--all", "stage everything")
  .option("-i, --interactive", "choose files from a list (needs a terminal)")
  .option("--allow-sensitive <path...>", "informed approval to stage these secret-class files")
  .option("--allow-oversize", "allow an oversized change")
  .option("--dry-run", "show what would be staged")
  .action(async (paths: string[], o: { all?: boolean; interactive?: boolean; allowSensitive?: string[]; allowOversize?: boolean; dryRun?: boolean }) => {
    process.exitCode = await guard(async (repo) => {
      header("🩸", "OATH · ADD", "Staging, with a guard on secrets", theme.ok);
      if (o.interactive) {
        if (o.all || paths.length || o.dryRun || o.allowSensitive || o.allowOversize) { fail("--interactive picks files itself; do not combine it with paths, --all, --dry-run or --allow-* flags."); return 1; }
        if (!tty()) { fail("--interactive needs a terminal. Use `aether oath add <paths>` in scripts."); return 1; }
        const p = new ReadlinePrompter();
        try { const r = await stageInteractive(repo, p, cliOut); return r.status === "blocked" ? 1 : 0; } finally { p.close(); }
      }
      if (!o.all && !paths.length) { fail("Say what to stage:  aether oath add .   |   add src/ README.md   |   add --all"); return 1; }
      const plan = planAdd(repo, o.all ? "all" : paths);
      if (plan.blocked) { fail(plan.blocked); return 1; }
      printAddPlan(plan);
      let allow = o.allowSensitive ?? [];
      if (plan.sensitive.length && tty() && !o.dryRun) {
        const p = new ReadlinePrompter();
        try { for (const s of plan.sensitive.filter((x) => !allow.includes(x.path))) { warn(`${s.path}: ${s.sensitive}. This can leak a secret into history permanently.`); if (await p.confirm(`Stage ${s.path} anyway?`, false)) allow = [...allow, s.path]; } } finally { p.close(); }
      }
      if (o.dryRun) { note(`Dry run: ${plan.files.length} file(s) would be staged.`); return 0; }
      const r = executeAdd(repo, plan, { allowSensitive: allow, allowOversize: o.allowOversize });
      if (!r.ok) { fail(r.error ?? "failed"); if (r.refused.length) note("Override only if you are certain:  aether oath add --allow-sensitive <path>"); return 1; }
      ok(`Staged ${r.staged.length} file(s).`); return 0;
    });
  });

const unstageCmd = new Command("unstage").description("Remove files from the index (your work tree is untouched)").argument("<paths...>").action(async (paths: string[]) => {
  process.exitCode = await guard((repo) => { header("🩸", "OATH · UNSTAGE", "Index only — nothing is deleted", theme.ok); const plan = planUnstage(repo, paths); plan.warnings.forEach(warn); const r = executeUnstage(repo, plan); if (!r.ok) { fail(r.error ?? "failed"); return 1; } ok(`Unstaged ${r.unstaged.join(", ")}`); return 0; });
});

const branchCmd = new Command("branch").description("Create, switch or create-and-switch (validated; never discards changes)")
  .argument("[name]", "create this branch (does not switch)")
  .option("--create <name>", "create a branch").option("--switch <name>", "switch to an existing branch").option("--create-and-switch <name>", "create and switch")
  .action(async (name: string | undefined, o: { create?: string; switch?: string; createAndSwitch?: string }) => {
    process.exitCode = await guard((repo) => {
      header("🩸", "OATH · BRANCH", "Validated, and your changes stay safe", theme.ok);
      const req: [BranchMode, string | undefined][] = [["create", o.create ?? name], ["switch", o.switch], ["create-switch", o.createAndSwitch]];
      const chosen = req.filter(([, n]) => n);
      if (chosen.length !== 1) { const st = getStatus(repo); note(`Current branch: ${st.branch ?? "(detached)"}`); note("Usage:  aether oath branch <name>  |  --switch <name>  |  --create-and-switch <name>"); return chosen.length ? 1 : 0; }
      const plan = planBranch(repo, { mode: chosen[0][0], name: chosen[0][1]! });
      plan.warnings.forEach(warn);
      if (plan.blocked) { fail(plan.blocked); return 1; }
      const r = executeBranch(repo, plan);
      if (!r.ok) { fail(r.error ?? "failed"); return 1; }
      ok(plan.noop ? `Already on ${plan.name}.` : plan.mode === "create" ? `Created ${plan.name} (still on ${plan.current}).` : `Now on ${plan.name}.`);
      if (plan.mode !== "create") { const st = getStatus(repo); if (!st.upstream) note("No upstream yet — `aether oath push` will offer to set one."); }
      return 0;
    });
  });

const commitCmd = new Command("commit").description("Analyse staged changes, propose and validate a message, commit after confirmation")
  .option("-m, --message <msg>", "commit message").option("--strict", "require Conventional Commits").option("--yes", "approve the commit (explicit)").option("--force", "commit a weak message (adds a curse trailer)").option("--allow-secrets", "commit even if secrets were found (dangerous)")
  .action(async (o: { message?: string; strict?: boolean; yes?: boolean; force?: boolean; allowSecrets?: boolean }) => {
    process.exitCode = await guard(async (repo) => {
      header("🩸", "OATH · COMMIT", "The spirits weigh your words", theme.ok);
      const strict = o.strict ?? loadOathConfig(repo.root).conventional;
      const interactive = tty() && !o.yes;
      const prompter = interactive ? new ReadlinePrompter() : undefined;
      try {
        let message = o.message?.trim() ?? "";
        const an = await analyzeStaged(repo, defaultProvider(), strict);
        if (!an.review.files.length) { fail("Nothing is staged. Stage files first (aether oath add <paths>)."); return 1; }
        note(an.review.stat);
        if (!message) {
          step(an.aiUsed ? "Suggestions (AI + local):" : "Suggestions (local — add NEBIUS_API_KEY for AI):");
          an.suggestions.forEach((s, i) => console.log(`  ${theme.brand.bold(`[${i + 1}]`)} ${s.message} ${theme.dim(`(${s.source})`)}`));
          if (!prompter) { fail('No message given. Re-run with -m "<message>" (or in a terminal to choose and edit).'); return 1; }
          const pick = await prompter.select("Pick a message", [...an.suggestions.map((s) => ({ label: s.message, value: s.message })), { label: "Write my own", value: "__own" }, { label: "Cancel", value: "__cancel" }]);
          if (pick === "__cancel") return 1;
          message = pick === "__own" ? await prompter.input("Message") : await prompter.input("Edit message (Enter keeps)", pick);
        }
        const plan = planCommit(repo, { message, strict, force: o.force, allowSecrets: o.allowSecrets });
        if (plan.blocked) { fail(plan.blocked); if (!plan.verdict.passed) { const a2 = an.suggestions.slice(0, 3); a2.forEach((s) => note(`try: ${s.message}`)); note('or force it:  aether oath commit -m "<msg>" --force'); } return 1; }
        plan.warnings.forEach(warn);
        const gw = makeGateway(repo, o.yes, prompter);
        const req = await gw.request({ kind: "git.commit", summary: `commit "${plan.message}"`, class: "approve", risk: "medium", reasons: ["creates a commit"], target: `${plan.files.length} staged file(s) on ${plan.branch ?? "detached HEAD"}`, binding: plan.stateHash, preview: renderCommitPreview(plan) });
        if (req.status === "pending") { console.log(theme.dim(renderCommitPreview(plan).split("\n").map((l) => "  " + l).join("\n"))); pendingHint(req); return 2; }
        if (req.status !== "approved") { warn("Commit cancelled."); return 1; }
        const r = executeCommit(repo, plan, "git.commit:" + req.id);
        if (!r.ok) { fail(r.explanation ?? r.error ?? "commit failed"); return 1; }
        ok(theme.ok.bold("Committed ") + theme.dim(`${r.sha}  ${plan.message}`)); return 0;
      } finally { prompter?.close(); }
    });
  });

const pushCmd = new Command("push").description("Push the branch to a remote after an explicit confirmation (never forces)")
  .argument("[remote]").argument("[branch]")
  .option("-u, --set-upstream", "set upstream tracking").option("--no-set-upstream", "do not set upstream").option("--yes", "approve the push (explicit)").option("--fetch", "fetch the remote first for accurate ahead/behind").option("--dry-run", "show the plan only")
  .action(async (remote: string | undefined, branch: string | undefined, o: { setUpstream?: boolean; yes?: boolean; fetch?: boolean; dryRun?: boolean }) => {
    process.exitCode = await guard(async (repo) => {
      header("🩸", "OATH · PUSH", "Publishing is a promise: previewed, confirmed, never forced", theme.ok);
      const prompter = tty() && !o.yes && !o.dryRun ? new ReadlinePrompter() : undefined;
      try {
        const gw = makeGateway(repo, o.yes, prompter);
        let plan = planPush(repo, { remote, branch, setUpstream: o.setUpstream });
        if (o.fetch && plan.remote && !o.dryRun) {
          const fr = await gw.request({ kind: "git.fetch", summary: `fetch ${plan.remote}`, class: "approve", risk: "low", reasons: ["network read"], target: `remote ${plan.remote}`, binding: argvDigest(["fetch", plan.remote!]), preview: `git fetch ${plan.remote}` });
          if (fr.status === "approved") { const f = fetchRemote(repo, plan.remote, "git.fetch:" + fr.id); f.ok ? ok(`Fetched ${plan.remote}`) : warn(f.error ?? "fetch failed"); plan = planPush(repo, { remote, branch, setUpstream: o.setUpstream }); }
        }
        if (plan.blocked) { plan.blockedKind === "up_to_date" ? ok(plan.blocked) : fail(plan.blocked); return plan.blockedKind === "up_to_date" ? 0 : 1; }
        renderPushPreview(plan).split("\n").forEach((l) => (l.startsWith("⚠") ? warn(l.slice(2)) : note(l)));
        if (o.dryRun) { note("Dry run: nothing was pushed."); return 0; }
        const req = await gw.request({ kind: "git.push", summary: `push ${plan.branch} to ${plan.remote}`, class: "approve", risk: "high", reasons: ["publishes commits to a remote", `remote ${plan.remote}`, `branch ${plan.branch}`], target: `${plan.branch} → ${plan.remote}`, binding: pushBinding(plan), preview: renderPushPreview(plan) });
        if (req.status === "pending") { pendingHint(req); return 2; }
        if (req.status !== "approved") { warn("Push cancelled."); return 1; }
        const r = executePush(repo, plan, "git.push:" + req.id);
        if (!r.ok) { fail(r.error?.message ?? "push failed"); if (r.error?.kind === "unknown" || r.error?.kind === "hook_declined") note(r.output.split("\n").slice(0, 6).join("\n")); return 1; }
        ok(theme.ok.bold("Pushed ") + theme.dim(`${plan.branch} → ${plan.remote}`)); return 0;
      } finally { prompter?.close(); }
    });
  });

const shipCmd = new Command("ship").description("Stage → review → commit → push in one controlled, non-interactive pass")
  .option("--all", "stage everything").option("--files <paths...>", "stage these paths").option("--branch <name>", "create or switch to this branch first").option("--remote <name>", "remote to push to")
  .option("-m, --message <msg>", "commit message (default: generated from the diff)").option("--strict", "require Conventional Commits").option("--force", "allow a weak message (curse trailer)")
  .option("--yes", "approve commit and push (explicit; required when not in a terminal)").option("--no-push", "stop after committing").option("--no-set-upstream", "do not set upstream").option("--fetch", "fetch before computing ahead/behind")
  .option("--allow-sensitive <path...>", "informed approval to stage these secret-class files").option("--allow-oversize", "allow an oversized change").option("--dry-run", "plan every step, execute none")
  .action(async (o: { all?: boolean; files?: string[]; branch?: string; remote?: string; message?: string; strict?: boolean; force?: boolean; yes?: boolean; push?: boolean; setUpstream?: boolean; fetch?: boolean; allowSensitive?: string[]; allowOversize?: boolean; dryRun?: boolean }) => {
    process.exitCode = await guard(async (repo) => {
      header("🩸", "OATH · SHIP", "One pass, every safety check, nothing silent", theme.ok);
      const prompter = tty() && !o.yes && !o.dryRun ? new ReadlinePrompter() : undefined;
      try {
        const r = await ship(repo, { all: o.all, files: o.files, branch: o.branch, remote: o.remote, message: o.message, strict: o.strict, force: o.force, noPush: o.push === false, setUpstream: o.setUpstream === false ? false : undefined, fetch: o.fetch, allowSensitive: o.allowSensitive, allowOversize: o.allowOversize, dryRun: o.dryRun }, { provider: defaultProvider(), gateway: makeGateway(repo, o.yes, prompter) });
        printReport(r);
        if (r.pendingApprovals.length) { pendingHint(r.pendingApprovals[0]); }
        else if (!r.ok) fail(`Stopped at ${r.stoppedAt}.`);
        else if (o.dryRun) note("Dry run: nothing was executed.");
        else ok(theme.ok.bold(r.pushed ? "Shipped." : "Committed.") + theme.dim(r.commit ? `  ${r.commit}` : ""));
        rule(); return exitFor(r);
      } finally { prompter?.close(); }
    });
  });

export const gitSubcommands = [statusCmd, addCmd, unstageCmd, branchCmd, commitCmd, pushCmd, shipCmd];
