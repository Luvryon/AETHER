import * as fs from "fs";
import * as path from "path";
import { gitRun } from "../../lib/git";
import { ensureLocalExclude } from "../../lib/git";
import { AuditLog } from "../audit";
import { GitExec } from "./exec";

export interface Repo { root: string; g: GitExec; audit: AuditLog; cwdRel: string }
export class NotARepo extends Error { constructor() { super("Not inside a git repository."); } }

/** Opens the repository containing `cwd`. All OATH work runs from the repo root; `cwdRel` lets user-typed paths be relative to where they stood. */
export function openRepo(cwd: string, opts: { audit?: AuditLog; auditDir?: boolean } = {}): Repo {
  const top = gitRun(["rev-parse", "--show-toplevel"], { cwd, readOnly: true });
  if (!top.ok) throw new NotARepo();
  const root = fs.realpathSync(top.stdout.trim());
  const rel = path.relative(root, fs.realpathSync(cwd)).split(path.sep).join("/");
  let audit = opts.audit;
  if (!audit) {
    ensureLocalExclude([".aether/"], root);
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    audit = new AuditLog(path.join(root, ".aether", "audit", `oath-${day}.jsonl`), `oath-${day}`);
  }
  return { root, g: new GitExec(root, audit), audit, cwdRel: rel === "." ? "" : rel };
}

/** Read-only handle for rituals that only LOOK at git (coffin, resurrect): no audit file is created, nothing is written. */
export function readOnlyRepo(cwd: string): Repo | null {
  const top = gitRun(["rev-parse", "--show-toplevel"], { cwd, readOnly: true });
  if (!top.ok) return null;
  const root = fs.realpathSync(top.stdout.trim());
  const noAudit = { append: () => ({}), head: "", file: "", runId: "" } as unknown as AuditLog;
  return { root, g: new GitExec(root), audit: noAudit, cwdRel: "" };
}
