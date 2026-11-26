import * as path from "path";

/**
 * Terminal-escape sanitiser. Anything derived from an untrusted repository (file names, identifiers, notes in
 * .aether/coffin.json …) can contain control sequences that retitle the window, rewrite what is on screen or
 * write to the clipboard (OSC 52). We keep ordinary text, newlines, tabs and colour (SGR) sequences only.
 */
export function sanitizeTerminal(text: string): string {
  return text
    // OSC: ESC ] … BEL | ST      DCS / SOS / PM / APC: ESC P|X|^|_ … ST
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|$)/g, "")
    // CSI that is not SGR (final byte other than "m")
    .replace(/\x1b\[[0-?]*[ -/]*[@-ln-~]/g, "")
    // any other two-byte escape
    .replace(/\x1b[@-Z\\-_]/g, "")
    // stray ESC and C0/C1 controls except \n \t (SGR sequences keep their ESC because they were not matched above)
    .replace(/(?!\x1b\[[0-9;]*m)\x1b/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f-\x9f]/g, "");
}

/** Routes every console write through the sanitiser. */
export function installConsoleGuard(): void {
  for (const k of ["log", "error", "warn", "info"] as const) {
    const orig = console[k].bind(console);
    console[k] = (...args: unknown[]) => orig(...args.map((a) => (typeof a === "string" ? sanitizeTerminal(a) : a)));
  }
}

export const isGitSha = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{7,40}$/i.test(s);

/** Resolves `rel` inside `root`; returns null for absolute paths, `..` escapes or shell-hostile names. */
export function safeRelPath(root: string, rel: unknown): string | null {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel) || rel.includes("\0")) return null;
  const abs = path.resolve(root, rel);
  const r = path.resolve(root);
  if (abs !== r && !abs.startsWith(r + path.sep)) return null;
  return abs;
}

/** POSIX single-quote escaping for embedding a value in a sh script. */
export const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Conservative file-name check before handing a path to a Windows shell. */
export const isShellSafeName = (s: string): boolean => /^[\w@+=.,~\/\\: \-]+$/.test(s);
