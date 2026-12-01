// Pure parsers for git plumbing output: no I/O, runs in Node and in the browser.
// Everything here consumes machine-readable (-z) output, so file names with spaces, quotes, newlines or
// non-ASCII characters round-trip exactly (git quotes/escapes them in the human-readable form).

export interface StatusEntry {
  /** Index (staged) column of `git status --porcelain=v1`. " " = unchanged in the index. */
  x: string;
  /** Work-tree column. " " = unchanged in the work tree. */
  y: string;
  path: string;
  /** Source path for renames/copies. */
  origPath?: string;
}

/** Parses `git status --porcelain=v1 -z` output. */
export function parseStatusZ(raw: string): StatusEntry[] {
  const parts = raw.split("\0");
  const out: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (rec.length < 4 || rec[2] !== " ") continue;
    const x = rec[0];
    const y = rec[1];
    const entry: StatusEntry = { x, y, path: rec.slice(3) };
    // Renames/copies carry a second NUL-terminated field: the original path.
    if (x === "R" || x === "C" || y === "R" || y === "C") entry.origPath = parts[++i];
    out.push(entry);
  }
  return out;
}

export const isConflict = (e: StatusEntry): boolean =>
  e.x === "U" || e.y === "U" || (e.x === "A" && e.y === "A") || (e.x === "D" && e.y === "D");
export const isStaged = (e: StatusEntry): boolean => e.x !== " " && e.x !== "?" && e.x !== "!";
export const isUnstaged = (e: StatusEntry): boolean => e.y !== " " && e.y !== "?" && e.y !== "!";
export const isUntracked = (e: StatusEntry): boolean => e.x === "?" && e.y === "?";
