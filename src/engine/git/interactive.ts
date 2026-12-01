import type { Prompter } from "./prompter";
import type { Out } from "./guided";
import { planAdd, executeAdd } from "./stage";
import type { Repo } from "./repo";

export interface StageOutcome { status: "done" | "skipped" | "blocked"; detail: string; staged: string[] }
const SKIP = "skip";

/**
 * Interactive staging shared by `aether oath add --interactive` and the guided workflow.
 * The user picks files from a previewed list; secret-class files are unchecked by default and need a
 * per-file confirmation; an oversized change needs its own confirmation. It never stages anything the
 * plan (planAdd) did not list, and it uses the same executeAdd guards as the non-interactive path.
 */
export async function stageInteractive(repo: Repo, p: Prompter, out: Out): Promise<StageOutcome> {
  const flat = { ...repo, cwdRel: "" } as Repo; // candidate paths are repo-root relative
  const ap = planAdd(flat, "all");
  if (ap.blocked) { out.info(ap.blocked); return { status: "skipped", detail: ap.blocked, staged: [] }; }
  ap.warnings.forEach((w) => out.warn(w));
  const mode = await p.select("What should be staged?", [
    { label: "Choose files", value: "pick" },
    { label: "Everything listed (sensitive files excluded)", value: "all" },
    { label: "Skip this step", value: SKIP },
  ]);
  if (mode === SKIP) return { status: "skipped", detail: "user skipped", staged: [] };
  let chosen = ap.files.filter((f) => !f.sensitive).map((f) => f.path);
  if (mode === "pick") {
    chosen = await p.multiselect("Files (space-separated numbers, Enter = defaults)", ap.files.map((f) => ({
      label: `${f.path}  [${f.status}]${f.sensitive ? `  ⚠ ${f.sensitive}` : ""}`, value: f.path, checked: !f.sensitive,
    })));
  }
  const allowSensitive: string[] = [];
  for (const s of ap.sensitive.filter((x) => chosen.includes(x.path))) {
    out.warn(`${s.path}: ${s.sensitive}. Committing it can leak a secret into git history permanently.`);
    if (await p.confirm(`Stage ${s.path} anyway?`, false)) allowSensitive.push(s.path);
    else chosen = chosen.filter((c) => c !== s.path);
  }
  let allowOversize = false;
  if (ap.oversized.length) { out.warn(`Oversized change: ${ap.oversized.join("; ")}`); allowOversize = await p.confirm("Stage the oversized change anyway?", false); }
  if (!chosen.length) return { status: "skipped", detail: "no files selected", staged: [] };
  const r = executeAdd(flat, planAdd(flat, chosen), { allowSensitive, allowOversize });
  if (r.ok) { out.ok(`Staged ${r.staged.length} file(s).`); return { status: "done", detail: `${r.staged.length} file(s)`, staged: r.staged }; }
  out.fail(r.error ?? "staging failed");
  return { status: "blocked", detail: r.error ?? "", staged: [] };
}
