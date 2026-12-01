// Codebase intelligence: deterministic, offline, bounded. Feeds agents, CLI (`aether context`), MCP and the dashboard.
import * as fs from "fs";
import * as path from "path";
import { collect } from "../lib/scan";
import { gitRun, changedFiles } from "../lib/git";
import { lineOf } from "../core/util";
import { redactSecrets } from "../core/redact";
import { isSecretPath } from "./secrets";

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".php", ".go", ".rs", ".java", ".rb", ".md"]);
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"];
const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "have", "not", "are", "was", "when", "does", "but", "bug", "fix", "add", "make", "should", "return", "returns", "wrong", "error", "please", "need", "want", "can", "its", "into", "than", "then", "there", "what", "why", "how", "isnt", "doesnt"]);

export interface Symbol { name: string; kind: string; file: string; line: number }
export interface GitSummary { isRepo: boolean; branch: string | null; head: string | null; dirtyFiles: number; recent: { sha: string; subject: string }[] }
export interface Hit { rel: string; score: number; reasons: string[]; snippet: { line: number; text: string }[] }
export interface ContextSummary {
  root: string; fileCount: number; languages: Record<string, number>; excludedSecretFiles: number; truncated: boolean;
  testCommands: string[][]; scripts: Record<string, string>; dependencies: string[];
  git: GitSummary; symbolCount: number; importEdges: number;
}

const SYMBOL_RES: { exts: string[]; re: RegExp; kind: (m: RegExpExecArray) => string }[] = [
  { exts: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"], re: /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/gm, kind: () => "function" },
  { exts: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"], re: /^[ \t]*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm, kind: () => "class" },
  { exts: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"], re: /^[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/gm, kind: () => "function" },
  { exts: [".py"], re: /^[ \t]*(def|class)\s+([A-Za-z_]\w*)/gm, kind: (m) => (m[1] === "def" ? "function" : "class") },
  { exts: [".php", ".go", ".rs", ".java", ".rb"], re: /^[ \t]*(?:pub\s+|public\s+|static\s+|private\s+|protected\s+)*(?:function|func|fn|def)\s+([A-Za-z_]\w*)/gm, kind: () => "function" },
];

function importsOf(text: string, ext: string, rel: string, files: Set<string>): string[] {
  const out = new Set<string>();
  const dir = path.posix.dirname(rel);
  const tryResolve = (base: string): string | null => {
    const norm = path.posix.normalize(base);
    const stripped = norm.replace(/\.(m?js|cjs)$/, "");
    for (const c of [norm, ...RESOLVE_EXTS.map((e) => norm + e), ...RESOLVE_EXTS.map((e) => stripped + e), ...RESOLVE_EXTS.map((e) => `${norm}/index${e}`)]) if (files.has(c)) return c;
    return null;
  };
  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    const re = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+|\.{1,2})["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) { const r = tryResolve(path.posix.join(dir, m[1])); if (r && r !== rel) out.add(r); }
  } else if (ext === ".py") {
    const re = /^\s*(?:from\s+(\.*)([\w.]*)\s+import|import\s+([\w.]+))/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const dots = m[1] ?? ""; const mod = (m[2] ?? m[3] ?? "").replace(/\./g, "/");
      const base = dots ? path.posix.join(dir, ...Array(Math.max(0, dots.length - 1)).fill(".."), mod) : mod;
      for (const c of [`${base}.py`, `${base}/__init__.py`, `${dir}/${mod}.py`]) if (mod && files.has(path.posix.normalize(c)) && path.posix.normalize(c) !== rel) { out.add(path.posix.normalize(c)); break; }
    }
  }
  return [...out];
}

export function tokenize(query: string): string[] {
  const parts = query.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length >= 3 && !STOP.has(t));
  return [...new Set(parts)];
}

export class ProjectContext {
  files: { rel: string; ext: string; bytes: number; lines: number }[] = [];
  imports: Record<string, string[]> = {};
  dependents: Record<string, string[]> = {};
  symbols: Symbol[] = [];
  summary!: ContextSummary;
  private texts = new Map<string, string>();

  static build(root: string, opts: { maxFiles?: number } = {}): ProjectContext {
    const c = new ProjectContext();
    const abs = path.resolve(root);
    const all = collect(abs, CODE_EXTS, { maxFiles: opts.maxFiles ?? 3000 });
    let excluded = 0;
    const kept = all.filter((f) => { if (isSecretPath(f.rel)) { excluded++; return false; } return true; });
    const set = new Set(kept.map((f) => f.rel));
    for (const f of kept) {
      c.texts.set(f.rel, f.text);
      c.files.push({ rel: f.rel, ext: f.ext, bytes: Buffer.byteLength(f.text), lines: f.text.split("\n").length });
      c.imports[f.rel] = importsOf(f.text, f.ext, f.rel, set);
      for (const dep of c.imports[f.rel]) (c.dependents[dep] ??= []).push(f.rel);
      for (const r of SYMBOL_RES) {
        if (!r.exts.includes(f.ext)) continue;
        r.re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = r.re.exec(f.text))) c.symbols.push({ name: m[2] && /^(def|class)$/.test(m[1] ?? "") ? m[2] : m[1], kind: r.kind(m), file: f.rel, line: lineOf(f.text, m.index) });
      }
    }
    const langs: Record<string, number> = {};
    for (const f of c.files) langs[f.ext] = (langs[f.ext] ?? 0) + 1;

    let scripts: Record<string, string> = {}; let deps: string[] = [];
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(abs, "package.json"), "utf-8")) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      scripts = Object.fromEntries(Object.entries(pkg.scripts ?? {}).filter(([, v]) => typeof v === "string"));
      deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    } catch { /* no package.json */ }
    const tests: string[][] = [];
    if (scripts.build) tests.push(["npm", "run", "build"]);
    if (scripts.test) tests.push(["npm", "test"]);
    else if (fs.existsSync(path.join(abs, "go.mod"))) tests.push(["go", "test", "./..."]);
    else if (fs.existsSync(path.join(abs, "Cargo.toml"))) tests.push(["cargo", "test"]);
    else if (c.files.some((f) => f.ext === ".py" && /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f.rel))) tests.push(["pytest"]);

    const g = gitRun(["rev-parse", "--is-inside-work-tree"], { cwd: abs, readOnly: true });
    const isRepo = g.ok && g.stdout.trim() === "true";
    const git: GitSummary = { isRepo, branch: null, head: null, dirtyFiles: 0, recent: [] };
    if (isRepo) {
      git.branch = gitRun(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: abs, readOnly: true }).stdout.trim() || null;
      git.head = gitRun(["rev-parse", "HEAD"], { cwd: abs, readOnly: true }).stdout.trim() || null;
      git.dirtyFiles = changedFiles(abs).length;
      git.recent = gitRun(["log", "-n", "5", "--format=%h%x09%s"], { cwd: abs, readOnly: true }).stdout.split("\n").filter(Boolean).map((l) => { const [sha, ...s] = l.split("\t"); return { sha, subject: s.join("\t") }; });
    }
    c.summary = { root: abs, fileCount: c.files.length, languages: langs, excludedSecretFiles: excluded, truncated: all.length >= (opts.maxFiles ?? 3000), testCommands: tests, scripts, dependencies: deps, git, symbolCount: c.symbols.length, importEdges: Object.values(c.imports).reduce((n, a) => n + a.length, 0) };
    return c;
  }

  text(rel: string): string | null { return this.texts.get(rel) ?? null; }

  retrieve(query: string, k = 8): Hit[] {
    const tokens = tokenize(query);
    const mentioned = new Set((query.match(/[\w./-]+\.[A-Za-z0-9]{1,5}/g) ?? []).map((p) => p.replace(/^\.\//, "")));
    const hits = new Map<string, Hit>();
    const bump = (rel: string, n: number, why: string): void => {
      const h = hits.get(rel) ?? { rel, score: 0, reasons: [], snippet: [] };
      h.score += n; if (!h.reasons.includes(why)) h.reasons.push(why); hits.set(rel, h);
    };
    for (const f of this.files) {
      const low = f.rel.toLowerCase(); const base = path.posix.basename(low);
      for (const m of mentioned) if (low === m || low.endsWith("/" + m)) bump(f.rel, 10, "named in the request");
      for (const t of tokens) {
        if (low.includes(t)) bump(f.rel, 3, `path matches "${t}"`);
        if (base.includes(t)) bump(f.rel, 2, `file name matches "${t}"`);
      }
      const text = this.texts.get(f.rel) ?? ""; const lower = text.toLowerCase();
      for (const t of tokens) {
        let n = 0; let i = -1;
        while (n < 5 && (i = lower.indexOf(t, i + 1)) !== -1) n++;
        if (n) bump(f.rel, 1 + n * 0.5, `mentions "${t}"`);
      }
    }
    for (const s of this.symbols) for (const t of tokens) {
      const n = s.name.toLowerCase();
      if (n === t) bump(s.file, 4, `defines ${s.kind} ${s.name}`);
      else if (n.includes(t)) bump(s.file, 2, `defines ${s.kind} ${s.name}`);
    }
    const top = [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 3);
    for (const h of top) for (const n of [...(this.imports[h.rel] ?? []), ...(this.dependents[h.rel] ?? [])]) bump(n, 1.5, `linked to ${h.rel}`);
    const ranked = [...hits.values()].sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel)).slice(0, k);
    for (const h of ranked) {
      const lines = (this.texts.get(h.rel) ?? "").split("\n");
      lines.forEach((l, i) => { if (h.snippet.length < 3 && tokens.some((t) => l.toLowerCase().includes(t))) h.snippet.push({ line: i + 1, text: l.trim().slice(0, 160) }); });
    }
    return ranked;
  }

  /** Text for a model: secret-free by construction (secret files never enter) and redacted again. Bounded. */
  renderForModel(hits: Hit[], maxChars = 12000): string {
    const s = this.summary;
    let out = `Project: ${s.fileCount} source files; languages ${JSON.stringify(s.languages)}; scripts ${JSON.stringify(s.scripts)}\n`;
    for (const h of hits) {
      const body = (this.texts.get(h.rel) ?? "").split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n");
      const block = `\n=== ${h.rel} (${h.reasons.slice(0, 2).join("; ")}) ===\n${body}\n`;
      if (out.length + block.length > maxChars) { out += `\n=== ${h.rel} (truncated) ===\n${block.slice(0, Math.max(0, maxChars - out.length - 40))}\n`; break; }
      out += block;
    }
    return redactSecrets(out.slice(0, maxChars));
  }
}
