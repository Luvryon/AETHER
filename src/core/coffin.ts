export interface ContextAnalysis {
  context_summary: string;
  next_steps: string[];
}

// Pure coffin helpers: no I/O, runs in Node and in the browser.

export interface CoffinFile {
  file: string;
  status: string;
  label: string;
  line?: number;
}

export interface CoffinData {
  version: 1;
  sealedAt: string;
  cwd: string;
  note: string;
  branch: string | null;
  head: string | null;
  stash: string | null;
  isGitRepo: boolean;
  files: CoffinFile[];
  summary: string;
  nextSteps: string[];
  resume: string[];
  source: "ai" | "local";
  model?: string;
  /** Unfinished business at sealing time (unpushed commits, staged-not-committed, verified runs awaiting apply). */
  loops?: string[];
}


export function localAnalysis(files: CoffinFile[], noteText: string): ContextAnalysis {
  const names = files.map((f) => f.file);
  const touched = files.slice(0, 3).map((f) => `\`${f.file}${f.line ? ":" + f.line : ""}\``).join(", ");
  const summary = files.length
    ? `You were working on ${touched}${files.length > 3 ? ` and ${files.length - 3} more file(s)` : ""} — "${noteText}".`
    : `No uncommitted changes were found. Your note: "${noteText}".`;

  const steps: string[] = [];
  if (files[0]) steps.push(`Reopen \`${files[0].file}\`${files[0].line ? ` at line ${files[0].line}` : ""} — that is where your last edit landed.`);
  const hasTests = names.some((n) => /\.(test|spec)\./.test(n) || /(^|\/)tests?\//.test(n));
  if (!hasTests && names.some((n) => /\.(ts|js|py|php|go|rb)$/.test(n))) steps.push("No test file was touched — add or run a test for the logic you changed.");
  else if (hasTests) steps.push("Run the test suite — you had test files in progress.");
  if (files.some((f) => f.status === "D")) steps.push("Double-check the deleted files — make sure no needed logic was lost.");
  if (files.some((f) => f.status === "??")) steps.push("Decide whether the new untracked files should be committed or ignored.");
  if (files.length > 5) steps.push(`Large change set (${files.length} files) — consider splitting it into smaller commits.`);
  steps.push("Review `git diff` and commit with a meaningful message (`aether oath`).");
  return { context_summary: summary, next_steps: steps.slice(0, 5) };
}

export function renderCoffinMarkdown(d: CoffinData): string {
  const files = d.files.length
    ? d.files.map((f) => `- \`${f.file}\`${f.line ? ` (line ${f.line})` : ""} — ${f.label}`).join("\n")
    : "_Working tree was clean._";
  const steps = d.nextSteps.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const resume = d.resume.length ? d.resume.map((c) => `- \`${c}\``).join("\n") : "_none detected_";
  return `# ⚰️ COFFIN

> Sealed ${d.sealedAt} · branch \`${d.branch ?? "n/a"}\` · HEAD \`${d.head?.slice(0, 8) ?? "n/a"}\`

## Last words
> ${d.note}

## Where you stopped
${d.summary}

## Next steps
${steps}

## Files in flight (${d.files.length})
${files}

${d.loops?.length ? `## Open loops\n${d.loops.map((l) => `- ${l}`).join("\n")}\n\n` : ""}## Resume with
${resume}

## Snapshot
${d.stash ? `Uncommitted changes are preserved as stash \`${d.stash.slice(0, 8)}\` (restore: \`aether resurrect --apply\`).` : "No stash created (nothing to preserve)."}

---
_Analysis: ${d.source === "ai" ? `AI · ${d.model}` : "local heuristics"} · sealed with \`aether coffin\`, wake with \`aether resurrect\`_
`;
}


/** Validates a coffin read from disk. The file may come from an untrusted repository: every field is re-typed, nothing is trusted. */
export function coerceCoffin(x: unknown): CoffinData | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
  const strs = (v: unknown, n: number): string[] => (Array.isArray(v) ? v.filter((i): i is string => typeof i === "string").slice(0, n) : []);
  const files: CoffinFile[] = Array.isArray(o.files)
    ? o.files
        .filter((f): f is Record<string, unknown> => !!f && typeof f === "object")
        .map((f) => ({ file: str(f.file), status: str(f.status), label: str(f.label), line: typeof f.line === "number" && Number.isFinite(f.line) ? f.line : undefined }))
        .filter((f) => f.file)
        .slice(0, 200)
    : [];
  return {
    version: 1,
    sealedAt: str(o.sealedAt, new Date(0).toISOString()),
    cwd: str(o.cwd),
    note: str(o.note),
    branch: typeof o.branch === "string" ? o.branch : null,
    head: typeof o.head === "string" ? o.head : null,
    stash: typeof o.stash === "string" ? o.stash : null,
    isGitRepo: o.isGitRepo === true,
    files,
    summary: str(o.summary),
    nextSteps: strs(o.nextSteps, 10),
    resume: strs(o.resume, 5),
    source: o.source === "ai" ? "ai" : "local",
    model: typeof o.model === "string" ? o.model : undefined,
  };
}
