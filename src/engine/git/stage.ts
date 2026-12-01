import * as fs from "fs";
import * as path from "path";
import { redactSecrets, containsSecret } from "../../core/redact";
import { secretPathReason } from "../secrets";
import { getStatus } from "./status";
import type { Repo } from "./repo";

export interface AddCandidate { path: string; status: string; sensitive?: string; bytes?: number; aetherArtifact?: boolean }
export interface AddPlan {
  targets: string[] | "all"; files: AddCandidate[]; sensitive: AddCandidate[]; oversized: string[];
  warnings: string[]; blocked?: string; skipped: string[];
}
export const OVERSIZE = { files: 200, fileBytes: 1_000_000, totalBytes: 10_000_000 };

function normTarget(repo: Repo, t: string): string | null {
  if (typeof t !== "string" || !t || t.includes("\0")) return null;
  const joined = path.posix.normalize(path.posix.join(repo.cwdRel || ".", t.replace(/\\/g, "/")));
  if (joined === ".." || joined.startsWith("../") || path.posix.isAbsolute(joined)) return null;
  return joined === "." ? "" : joined.replace(/\/$/, "");
}
const matches = (t: string, p: string): boolean => t === "" || p === t || p.startsWith(t + "/");

export function planAdd(repo: Repo, targets: string[] | "all"): AddPlan {
  const plan: AddPlan = { targets, files: [], sensitive: [], oversized: [], warnings: [], skipped: [] };
  const st = getStatus(repo);
  if (st.conflicts.length) return { ...plan, blocked: `Unresolved merge conflicts: ${st.conflicts.join(", ")}. Resolve them first.` };
  if (st.inProgress) return { ...plan, blocked: `A ${st.inProgress} is in progress. Finish or abort it first.` };
  const norm = targets === "all" ? [""] : targets.map((t) => normTarget(repo, t));
  if (norm.some((n) => n === null)) return { ...plan, blocked: "A path is empty or points outside the repository." };
  const want = norm as string[];
  const cand = new Map<string, string>();
  for (const e of st.unstaged) cand.set(e.path, e.code);
  for (const u of st.untracked) cand.set(u, "??");
  const used = new Set<string>();
  let total = 0;
  for (const [p, code] of [...cand].sort(([a], [b]) => a.localeCompare(b))) {
    const hit = want.filter((t) => matches(t, p));
    if (!hit.length) continue;
    hit.forEach((h) => used.add(h));
    if (p.startsWith(".aether/") || p === ".aether") { plan.skipped.push(p); continue; }
    const c: AddCandidate = { path: p, status: code };
    if (p === "COFFIN.md") c.aetherArtifact = true;
    const reason = secretPathReason(p);
    if (reason) c.sensitive = reason;
    try {
      const abs = path.join(repo.root, p); const stt = fs.lstatSync(abs);
      if (stt.isFile()) {
        c.bytes = stt.size; total += stt.size;
        if (stt.size > OVERSIZE.fileBytes) plan.oversized.push(`${p} (${Math.round(stt.size / 1024)} KB)`);
        else if (!reason && stt.size <= 256 * 1024) { const txt = fs.readFileSync(abs, "utf-8"); if (!txt.includes("\0") && containsSecret(txt)) c.sensitive = "content looks like a secret (key, token or password assignment)"; }
      }
    } catch { /* deleted file: nothing to read */ }
    plan.files.push(c);
    if (c.sensitive) plan.sensitive.push(c);
  }
  for (const t of want) if (!used.has(t)) plan.warnings.push(`"${t || "."}" matched no changed files`);
  if (plan.files.length > OVERSIZE.files) plan.oversized.push(`${plan.files.length} files in one change`);
  if (total > OVERSIZE.totalBytes) plan.oversized.push(`${Math.round(total / 1e6)} MB in total`);
  if (plan.skipped.length) plan.warnings.push(`AETHER's own .aether/ files are never staged (${plan.skipped.length} skipped)`);
  if (plan.files.some((f) => f.aetherArtifact)) plan.warnings.push("COFFIN.md is an AETHER artifact — usually not meant to be committed");
  if (!plan.files.length) plan.blocked = "Nothing to stage: no matching changes.";
  return plan;
}

export interface AddResult { ok: boolean; staged: string[]; refused: AddCandidate[]; error?: string }
/** Stages exactly the previewed file list. Sensitive files need their exact path in `allowSensitive`; oversize needs `allowOversize`. */
export function executeAdd(repo: Repo, plan: AddPlan, o: { allowSensitive?: string[]; allowOversize?: boolean } = {}): AddResult {
  if (plan.blocked) return { ok: false, staged: [], refused: [], error: plan.blocked };
  const allow = new Set(o.allowSensitive ?? []);
  const refused = plan.sensitive.filter((s) => !allow.has(s.path));
  if (refused.length) { repo.audit.append("oath.add.refused", { files: refused.map((r) => ({ path: r.path, why: r.sensitive })) }); return { ok: false, staged: [], refused, error: `Refusing to stage secret-class files without explicit approval: ${refused.map((r) => `${r.path} (${r.sensitive})`).join("; ")}` }; }
  if (plan.oversized.length && !o.allowOversize) return { ok: false, staged: [], refused: [], error: `Oversized change (${plan.oversized.join("; ")}). Re-run with --allow-oversize if this is intended.` };
  const paths = plan.files.map((f) => f.path);
  for (let i = 0; i < paths.length; i += 100) {
    const r = repo.g.run(["add", "--", ...paths.slice(i, i + 100)]);
    if (!r.ok) return { ok: false, staged: paths.slice(0, i), refused: [], error: r.stderr || "git add failed" };
  }
  repo.audit.append("oath.add", { count: paths.length, files: paths.slice(0, 200), allowedSensitive: [...allow] });
  return { ok: true, staged: paths, refused: [] };
}

export interface UnstagePlan { files: string[]; blocked?: string; warnings: string[] }
export function planUnstage(repo: Repo, targets: string[]): UnstagePlan {
  const st = getStatus(repo);
  const want = targets.map((t) => normTarget(repo, t));
  if (!targets.length || want.some((w) => w === null)) return { files: [], warnings: [], blocked: "Give at least one path inside the repository." };
  const files = st.staged.filter((e) => (want as string[]).some((t) => matches(t, e.path))).map((e) => e.path);
  const warnings = (want as string[]).filter((t) => !st.staged.some((e) => matches(t, e.path))).map((t) => `"${t || "."}" has nothing staged`);
  return { files, warnings, blocked: files.length ? undefined : "Nothing staged matches." };
}
export function executeUnstage(repo: Repo, plan: UnstagePlan): { ok: boolean; unstaged: string[]; error?: string } {
  if (plan.blocked) return { ok: false, unstaged: [], error: plan.blocked };
  const unborn = getStatus(repo).unborn;
  for (let i = 0; i < plan.files.length; i += 100) {
    const chunk = plan.files.slice(i, i + 100);
    const r = unborn ? repo.g.run(["rm", "--cached", "-r", "-q", "--", ...chunk]) : repo.g.run(["restore", "--staged", "--", ...chunk]);
    if (!r.ok) return { ok: false, unstaged: plan.files.slice(0, i), error: r.stderr };
  }
  repo.audit.append("oath.unstage", { files: plan.files.slice(0, 200) });
  return { ok: true, unstaged: plan.files };
}

export interface StagedReview { files: { path: string; added: number | null; deleted: number | null; binary: boolean }[]; stat: string; diff: string; diffTruncated: boolean; secretFindings: { path: string; line: string }[] }
export const MAX_DIFF = 100_000;
export function reviewStaged(repo: Repo): StagedReview {
  const num = (repo.g.read(["diff", "--cached", "--numstat", "-z", "--no-ext-diff", "--no-textconv"]) ?? "").split("\0").filter(Boolean);
  const files: StagedReview["files"] = [];
  for (let i = 0; i < num.length; i++) {
    const m = num[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/); if (!m) continue;
    let p = m[3]; if (p === "") { i += 2; p = num[i] ?? ""; } // rename: old and new follow as separate fields
    files.push({ path: p, added: m[1] === "-" ? null : Number(m[1]), deleted: m[2] === "-" ? null : Number(m[2]), binary: m[1] === "-" });
  }
  const stat = (repo.g.read(["diff", "--cached", "--stat", "--no-ext-diff"]) ?? "").trim();
  const raw = repo.g.read(["diff", "--cached", "--no-ext-diff", "--no-textconv", "-U3"]) ?? "";
  const secretFindings: StagedReview["secretFindings"] = []; let cur = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("+++ ")) cur = line.replace(/^\+\+\+ (b\/)?/, "");
    else if (line.startsWith("+") && containsSecret(line.slice(1)) && secretFindings.length < 20) secretFindings.push({ path: cur, line: redactSecrets(line.slice(1)).slice(0, 120) });
  }
  const stagedPaths = new Set(files.map((f) => f.path));
  for (const p of stagedPaths) { const why = secretPathReason(p); if (why && !secretFindings.some((s) => s.path === p)) secretFindings.push({ path: p, line: `(${why})` }); }
  const diff = redactSecrets(raw);
  return { files, stat, diff: diff.slice(0, MAX_DIFF), diffTruncated: diff.length > MAX_DIFF, secretFindings };
}
