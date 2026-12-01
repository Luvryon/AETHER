import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { validateCommit, suggestFromFiles, type Verdict } from "../../core/oath";
import { redactSecrets } from "../../core/redact";
import { extractJson, tryComplete, type Provider } from "../provider";
import { getStatus } from "./status";
import { reviewStaged, type StagedReview } from "./stage";
import type { Repo } from "./repo";

export const CURSE = "Cursed-By: aether (weak oath — marked as technical debt)";
export interface OathConfig { conventional: boolean }
/** `.aether/config.json` comes from the repository: only a typed boolean is trusted, and it can only make OATH stricter or looser about message style. */
export function loadOathConfig(root: string, env: NodeJS.ProcessEnv = process.env): OathConfig {
  let conventional = env.AETHER_OATH_STRICT === "1";
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, ".aether", "config.json"), "utf-8")) as { oath?: { conventional?: unknown } };
    if (j.oath?.conventional === true) conventional = true;
  } catch { /* no config */ }
  return { conventional };
}

export interface Suggestion { message: string; source: "ai" | "local" }
export interface CommitAnalysis { review: StagedReview; suggestions: Suggestion[]; aiUsed: boolean; aiError?: string }

export async function analyzeStaged(repo: Repo, provider: Provider, strict: boolean): Promise<CommitAnalysis> {
  const review = reviewStaged(repo);
  const local = suggestFromFiles("", review.files.map((f) => ({ file: f.path, status: "M" }))).filter((m) => validateCommit(m, strict).passed).map((message) => ({ message, source: "local" as const }));
  let ai: Suggestion[] = []; let aiError: string | undefined; let aiUsed = false;
  if (provider.available() && review.files.length) {
    const system = "You write Conventional Commit messages. Using the staged diff, write exactly 3 specific alternatives: type(scope): description, imperative mood, max 72 chars. Reply with RAW JSON only: {\"messages\": [\"…\",\"…\",\"…\"]}";
    const r = await tryComplete(provider, system, `Staged files:\n${review.stat}\n\nDiff:\n${review.diff.slice(0, 8000)}`, 0.5);
    aiError = r.error;
    const obj = r.text ? extractJson<{ messages?: unknown }>(r.text) : null;
    if (Array.isArray(obj?.messages)) {
      ai = (obj!.messages as unknown[]).filter((m): m is string => typeof m === "string").map((m) => m.trim().replace(/^["']|["']$/g, "")).filter((m) => m.length <= 72 && !/[\r\n\0]/.test(m) && validateCommit(m, strict).passed).slice(0, 3).map((message) => ({ message, source: "ai" as const }));
      aiUsed = ai.length > 0;
    } else if (r.text && !aiError) aiError = "the model's reply was not valid JSON";
  }
  return { review, suggestions: [...ai, ...local], aiUsed, aiError };
}

export interface CommitPlan {
  message: string; verdict: Verdict; curse: boolean; files: StagedReview["files"]; stat: string;
  secretFindings: StagedReview["secretFindings"]; stateHash: string; warnings: string[]; blocked?: string; branch: string | null;
}
const hashStaged = (repo: Repo): string => crypto.createHash("sha256").update(repo.g.read(["diff", "--cached", "--binary", "--no-ext-diff"]) ?? "").digest("hex");

export function planCommit(repo: Repo, o: { message: string; strict?: boolean; force?: boolean; allowSecrets?: boolean }): CommitPlan {
  const st = getStatus(repo);
  const review = reviewStaged(repo);
  const verdict = validateCommit(o.message, !!o.strict);
  const plan: CommitPlan = { message: o.message.trim(), verdict, curse: false, files: review.files, stat: review.stat, secretFindings: review.secretFindings, stateHash: hashStaged(repo), warnings: [], branch: st.branch };
  if (st.conflicts.length) return { ...plan, blocked: `Unresolved merge conflicts: ${st.conflicts.join(", ")}.` };
  if (!st.staged.length) return { ...plan, blocked: "Nothing is staged. Stage files first (aether oath add <paths>)." };
  if (/[\0]/.test(o.message) || !o.message.trim()) return { ...plan, blocked: "The commit message is empty." };
  if (!verdict.passed) {
    if (!o.force) return { ...plan, blocked: `The spirits reject this message: ${verdict.reason}` };
    plan.curse = true; plan.warnings.push(`Weak oath forced (${verdict.reason}); a "Cursed-By" trailer will be added.`);
  }
  if (plan.secretFindings.length && !o.allowSecrets) return { ...plan, blocked: `The staged changes contain secrets: ${plan.secretFindings.map((s) => `${s.path}`).join(", ")}. Unstage them (aether oath unstage <path>) or pass --allow-secrets if you are certain.` };
  if (plan.secretFindings.length) plan.warnings.push("Committing despite secret findings (explicit --allow-secrets).");
  for (const k of ["user.name", "user.email"]) if (!(repo.g.read(["config", "--get", k]) ?? "").trim()) return { ...plan, blocked: `git has no ${k}. Set it yourself (git config ${k} "…") — AETHER never edits your git identity.` };
  if (st.detached) plan.warnings.push("HEAD is detached: this commit will not belong to any branch.");
  if (st.branch && ["main", "master"].includes(st.branch)) plan.warnings.push(`You are committing directly on "${st.branch}".`);
  if (review.files.length > 50) plan.warnings.push(`Large commit: ${review.files.length} files. Consider splitting it.`);
  return plan;
}

export function renderCommitPreview(p: CommitPlan): string {
  return [`Commit on ${p.branch ?? "(detached HEAD)"}`, `Message: ${p.message}`, `Files (${p.files.length}):`, p.stat, ...(p.warnings.map((w) => `⚠ ${w}`))].join("\n");
}

export interface CommitResult { ok: boolean; sha?: string; summary?: string; error?: string; explanation?: string }
export function explainCommitError(stderr: string): string {
  if (/Please tell me who you are|unable to auto-detect email|empty ident/i.test(stderr)) return "git has no author identity configured. Run git config user.name / user.email.";
  if (/nothing to commit|no changes added/i.test(stderr)) return "Nothing to commit.";
  if (/hook|rejected/i.test(stderr)) return "A git hook rejected the commit; read its message above and fix the cause (AETHER does not bypass hooks).";
  if (/index\.lock/i.test(stderr)) return "Another git process holds the index lock. Wait for it to finish (or remove a stale .git/index.lock yourself).";
  return redactSecrets(stderr.split("\n")[0] ?? "git commit failed");
}
/** Re-validates against the CURRENT index (TOCTOU guard) before committing. `approvedKind` must come from a settled approval. */
export function executeCommit(repo: Repo, plan: CommitPlan, approvedKind: string): CommitResult {
  if (plan.blocked) return { ok: false, error: plan.blocked };
  if (hashStaged(repo) !== plan.stateHash) return { ok: false, error: "The staged changes changed since the preview. Review again." };
  const msg = plan.curse ? `${plan.message}\n\n${CURSE}` : plan.message;
  const r = repo.g.run(["commit", "-F", "-", ...(plan.curse ? ["--no-verify"] : [])], { input: msg + "\n", approvedKind, binding: plan.stateHash });
  repo.audit.append("oath.commit", { ok: r.ok, message: plan.message, files: plan.files.length, curse: plan.curse, branch: plan.branch, stderr: r.ok ? undefined : r.stderr.slice(0, 300) });
  if (!r.ok) return { ok: false, error: r.stderr || r.stdout, explanation: explainCommitError(`${r.stderr}\n${r.stdout}`) };
  const sha = (repo.g.read(["rev-parse", "--short", "HEAD"]) ?? "").trim();
  return { ok: true, sha, summary: r.stdout.split("\n")[0] };
}
