import { localWhisper } from "@core/whisper";
import { validateCommit, suggestFromFiles } from "@core/oath";
import { parseEnv, analyzeDrift, buildExample, keysUsedIn, type EnvFile } from "@core/drift";
import { analyzeFiles } from "@core/sweep";
import { localRoute, ALL_COMMANDS } from "@core/router";
import { NPM, PYPI, parseManifests, findUsages } from "@core/exorcise";
import { localAnalysis, renderCoffinMarkdown, coerceCoffin, type CoffinData, type CoffinFile } from "@core/coffin";
import type { SourceFile } from "@core/types";
import { Out, type Seg } from "./out";
import { DEMO } from "./demo";

/**
 * A sandboxed shell over an in-memory project. Every `aether …` ritual runs the SAME engines as the CLI (src/core).
 * Output is a list of typed segments — never HTML — so rendering it can not execute anything.
 */

const KEY = "aether-term-v2";
const CODE_EXTS = [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".php", ".html", ".vue", ".svelte", ".ejs", ".hbs", ".twig", ".json", ".yml", ".yaml"];
const NON_SOURCE = [".json", ".yml", ".yaml", ".html"];

export interface ShellState {
  vfs: Record<string, string>;
  base: Record<string, string>;
  staged: Record<string, string>;
  commits: { sha: string; msg: string }[];
  coffin: CoffinData | null;
  touch: Record<string, number>;
  clock: number;
}

export interface ExecResult {
  out: Seg[];
  clear?: boolean;
  reject?: boolean;
  coffin?: boolean;
}

const fresh = (): ShellState => ({
  vfs: { ...DEMO }, base: { ...DEMO }, staged: {},
  commits: [{ sha: fakeSha("init"), msg: "chore: initial commit" }],
  coffin: null, touch: {}, clock: 0,
});

const isStrMap = (x: unknown): x is Record<string, string> => !!x && typeof x === "object" && !Array.isArray(x) && Object.values(x as object).every((v) => typeof v === "string");

function load(storage?: Storage): ShellState {
  try {
    const raw = storage?.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<ShellState>;
      if (isStrMap(s.vfs) && isStrMap(s.base) && isStrMap(s.staged ?? {}) && Array.isArray(s.commits)) {
        return {
          vfs: s.vfs, base: s.base, staged: s.staged ?? {},
          commits: s.commits.filter((c) => typeof c?.sha === "string" && typeof c?.msg === "string").slice(0, 50),
          coffin: coerceCoffin(s.coffin), touch: (s.touch as Record<string, number>) ?? {}, clock: typeof s.clock === "number" ? s.clock : 0,
        };
      }
    }
  } catch { /* storage unavailable or corrupt: start fresh */ }
  return fresh();
}

function fakeSha(str: string): string {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return ("0000000" + h.toString(16)).slice(-7);
}
const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const extOf = (n: string) => { const l = n.toLowerCase(); if (l.endsWith(".blade.php")) return ".blade.php"; const m = l.match(/\.[a-z0-9]+$/); return m ? m[0] : ""; };
const timeAgo = (d: Date) => { const s = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000)); if (s < 60) return `${s}s ago`; const m = Math.floor(s / 60); return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`; };

/** Splits a command line like a POSIX shell would (quotes, backslash-escapes), emitting `>` / `>>` as their own tokens. */
export function tokenize(line: string): string[] {
  const out: string[] = []; let cur = ""; let q: string | null = null; let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === "\\" && q === '"' && /["\\$]/.test(line[i + 1] ?? "")) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ""; has = false; }
    else if (ch === ">") { if (cur || has) out.push(cur); cur = ""; has = false; if (line[i + 1] === ">") { out.push(">>"); i++; } else out.push(">"); }
    else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

export class Shell {
  private S: ShellState;
  constructor(private storage?: Storage) { this.S = load(storage); }

  get state(): ShellState { return this.S; }
  hasCoffin(): boolean { return this.S.coffin !== null; }
  private save(): void { try { this.storage?.setItem(KEY, JSON.stringify(this.S)); } catch { /* ignore */ } }
  reset(): void { this.S = fresh(); this.save(); }

  private files(): SourceFile[] { return Object.keys(this.S.vfs).filter((n) => n !== "COFFIN.md").sort().map((n) => ({ rel: n, ext: extOf(n), text: this.S.vfs[n] })); }
  private code(): SourceFile[] { return this.files().filter((f) => CODE_EXTS.includes(f.ext)); }

  private changes() {
    const S = this.S; const all = new Set([...Object.keys(S.vfs), ...Object.keys(S.base)]);
    const out: { file: string; status: string; label: string; line?: number; staged: boolean }[] = [];
    [...all].sort().forEach((f) => {
      if (f === "COFFIN.md") return;
      const cur = S.vfs[f], b = S.base[f]; if (cur === b) return;
      const status = b === undefined ? "??" : cur === undefined ? "D" : "M";
      let line: number | undefined;
      if (status === "M") { const a = b.split("\n"), c = cur.split("\n"); for (let i = 0; i < c.length; i++) if (a[i] !== c[i]) { line = i + 1; break; } }
      else if (status === "??") line = 1;
      out.push({ file: f, status, label: status === "M" ? "modified" : status === "D" ? "deleted" : "untracked", line, staged: S.staged[f] === cur });
    });
    return out;
  }

  // ───────────── rituals ─────────────
  private whisper(text: string): ExecResult {
    const o = new Out().hdr("ERROR TRANSLATOR", "From ghost-speak to human", "c");
    o.s("d", "  Heard:\n").s("d", `    ${text.slice(0, 300)}\n\n`).rule();
    const r = localWhisper(text);
    if (!r) return { out: o.warn("This curse isn't in the grimoire yet.").note("The CLI can send any error to an AI model when NEBIUS_API_KEY is set.").segs };
    o.nl().s("c", "  What happened\n").t(`  ${r.cause}\n\n`).s("g", "  How to fix it\n").t(`  ${r.fix}\n\n`).rule();
    return { out: o.segs };
  }

  private judge(msg: string): { ok: true } | { ok: false; out: Seg[] } {
    const v = validateCommit(msg);
    if (v.passed) return { ok: true };
    const sug = suggestFromFiles(msg, this.changes().map((c) => ({ file: c.file, status: c.status })));
    const o = new Out().hdr("THE OATH", "Weak oaths are rejected by the spirits", "r");
    o.s("r", "  The Code Spirits are displeased.\n").s("r", `     "${msg}" is not an acceptable sacrifice.\n`).s("d", `     Reason: ${v.reason}\n\n`).rule().nl();
    o.s("a", "  The spirits offer these instead:\n\n");
    sug.forEach((s, i) => o.t("  ").s("a", `[${i + 1}] `).t(`${s}\n`));
    o.nl().note(`Try one of them:  git commit -m "${sug[0]}"`);
    return { ok: false, out: o.segs };
  }

  private doCommit(msg: string): Seg[] {
    const S = this.S; const staged = this.changes().filter((c) => c.staged);
    if (!staged.length) return new Out().warn("Nothing staged. Run `git add .` first.").segs;
    staged.forEach((c) => { if (c.status === "D") delete S.base[c.file]; else S.base[c.file] = S.vfs[c.file]; delete S.staged[c.file]; });
    const sha = fakeSha(msg + S.commits.length); S.commits.unshift({ sha, msg });
    return new Out().t("[main ").s("g", sha).t(`] ${msg}\n ${staged.length} file${staged.length > 1 ? "s" : ""} changed\n`).segs;
  }

  private oath(msg: string): ExecResult {
    const j = this.judge(msg);
    if (j.ok) {
      const o = new Out().hdr("THE OATH", "The spirits weigh your words", "g").ok("The spirits accept your oath.", `  "${msg}"`);
      return { out: [...o.segs, ...this.doCommit(msg)] };
    }
    return { out: j.out, reject: true };
  }

  private sweep(): ExecResult {
    const r = analyzeFiles(this.code(), null, { pkgJson: this.S.vfs["package.json"], orphans: true });
    const o = new Out().hdr("DEADCODE HUNTER", "The Graveyard Detective traces every call", "a").note(`Scanned ${r.scanned} files · tracing function/class references across the whole project`).nl();
    if (!r.items.length) return { out: o.ok("The graveyard is empty.").segs };
    let last = "";
    r.items.forEach((i) => {
      if (i.file !== last) { o.s("c", `  ${i.file}\n`); last = i.file; }
      o.t("   ").s(i.confidence === "high" ? "r" : "a", pad(`[${i.confidence}]`, 9)).s("d", pad(`L${i.line}`, 5)).t(" ");
      if (i.kind === "file") o.t("orphan file\n"); else o.t(`${i.kind} `).s("b", i.name + (i.kind === "class" ? "" : "()")).nl();
      o.s("d", `            ${i.why}\n`);
    });
    const hi = r.items.filter((i) => i.confidence === "high").length;
    o.nl().rule().t("  ").s("r", String(hi)).t(" high-confidence · ").s("a", String(r.items.length - hi)).t(" medium-confidence candidates\n");
    o.note("high = not exported and never referenced → safe to delete.").note("Static analysis is textual: dynamic calls and reflection may hide usages.");
    return { out: o.segs };
  }

  private exorcise(args: string[]): ExecResult {
    const m = parseManifests(this.S.vfs["package.json"], this.S.vfs["requirements.txt"]);
    const o = new Out().hdr("ZOMBIE DEPENDENCY EXORCIST", "Finding the undead in your manifests", "r").note(`Read ${m.deps.length} dependencies from ${m.files.join(" + ")}`).nl();
    const src = this.code().filter((f) => !NON_SOURCE.includes(f.ext));
    let n = 0, used = 0;
    m.deps.forEach((d) => {
      const z = d.eco === "npm" ? NPM[d.name] : PYPI[d.name]; if (!z) return; n++;
      const u = findUsages(src, d); const col = z.severity === "security" ? "r" : z.severity === "deprecated" ? "a" : "c";
      o.t("  ").s("b", d.name).s("d", `@${d.version}`).t("  ").s(col, `[${z.severity}]`).nl();
      o.s("d", `     ${z.reason}\n`).t("     ").s("g", `replace with ${z.alt}\n`).s("d", `     tip: ${z.tip}\n`);
      if (u.length) {
        used++; o.s("d", `     used in ${new Set(u.map((x) => x.file)).size} file(s):\n`);
        u.slice(0, 4).forEach((x) => o.s("d", `       ${x.file}:${x.line}  ${x.text}\n`));
      } else o.s("d", "     not imported anywhere in source — likely safe to simply uninstall\n");
      o.nl();
    });
    if (!n) return { out: o.ok("No zombies detected.").segs };
    if (args.includes("--rewrite") || args.includes("--apply")) o.rule().warn("--rewrite is performed by an AI model: use the CLI with NEBIUS_API_KEY. The browser sandbox only analyses.");
    else if (used) o.note("The CLI can rewrite these files for you:  aether exorcise --rewrite");
    return { out: o.rule().t("  ").s("r", String(n)).t(" zombie(s) found.\n").segs };
  }

  private drift(args: string[]): ExecResult {
    const S = this.S; const exName = ".env.example";
    const names = Object.keys(S.vfs).filter((n) => /^\.env(\.|$)/.test(n) || /\.env$/.test(n));
    const all: EnvFile[] = names.map((n) => ({ name: n, keys: parseEnv(S.vfs[n]) }));
    const ex = all.find((f) => f.name === exName);
    const used = keysUsedIn(this.code().filter((f) => !NON_SOURCE.includes(f.ext)));
    const r = analyzeDrift(all, ex, used); const keys = [...r.union].sort();
    const w = Math.max(14, ...keys.map((k) => k.length), 8) + 2;
    const o = new Out().hdr("CONFIG DRIFT DETECTOR", "Keeping every environment in agreement", "c").note(`Compared: ${names.join(", ")}  ·  ${used.size} variable(s) read in code`).nl();
    o.t("  ").s("d", pad("VARIABLE", w) + all.map((f) => pad(f.name.replace(/^\.env\.?/, "") || "env", 12)).join("")).nl();
    keys.forEach((k) => { o.t("  " + pad(k, w)); all.forEach((f) => o.s(f.keys.has(k) ? "g" : "r", f.keys.has(k) ? "●" : "○").t(" ".repeat(11))); o.nl(); });
    o.nl();
    if (!r.unique.length) o.ok("No drift. Every environment agrees.");
    r.unique.forEach((i) => (i.level === "error" ? o.fail(i.msg) : o.warn(i.msg)));
    if (args.includes("--fix")) {
      const known = new Map<string, string>();
      all.forEach((f) => f.keys.forEach((v, k) => { if (!known.has(k) || (!known.get(k) && v)) known.set(k, v); }));
      const existing = ex ? ex.keys : new Map<string, string>();
      const missing = [...r.union].filter((k) => !existing.has(k)).sort();
      S.vfs[exName] = buildExample(S.vfs[exName] !== undefined ? S.vfs[exName] : null, missing, known);
      o.nl().ok(`${exName} ${missing.length ? `updated with ${missing.length} variable(s)` : "is already complete"}`, "  (secret values are always blanked)").note("See it:  cat .env.example");
    } else if (r.unique.length) o.nl().note("Fix automatically:  aether drift --fix");
    return { out: o.nl().rule().segs };
  }

  private coffin(note: string): ExecResult {
    const S = this.S;
    const files: CoffinFile[] = this.changes().map((c) => ({ file: c.file, status: c.status, label: c.label, line: c.line }));
    files.sort((a, b) => (S.touch[b.file] ?? 0) - (S.touch[a.file] ?? 0));
    const o = new Out().hdr("CRYOSTASIS", "Freezing your mental + physical context", "a").note("Directory: ~/demo-shop");
    o.t("  ").s("a", "›").t(` Physical snapshot: ${files.length} file(s) in flight on `).s("c", "main").nl();
    files.slice(0, 6).forEach((f) => o.s("d", `     ${f.file}${f.line ? ":" + f.line : ""} — ${f.label}\n`));
    o.t("  ").s("a", "›").t(` Git snapshot: ${files.length ? "in the real CLI your changes are preserved as a stash (working tree untouched)" : "nothing to preserve"}\n`);
    const a = localAnalysis(files, note);
    const data: CoffinData = { version: 1, sealedAt: new Date().toISOString(), cwd: "~/demo-shop", note, branch: "main", head: fakeSha("head" + S.commits.length) + "0000000000", stash: null, isGitRepo: true, files, summary: a.context_summary, nextSteps: a.next_steps, resume: [], source: "local" };
    S.coffin = data; S.vfs["COFFIN.md"] = renderCoffinMarkdown(data);
    o.nl().rule().ok("The coffin is sealed.", "  → COFFIN.md").note("When you return:  aether resurrect   ·   read it:  cat COFFIN.md").nl();
    return { out: o.segs, coffin: true };
  }

  private resurrect(): ExecResult {
    const d = this.S.coffin; const o = new Out().hdr("RESURRECTION", "The dead have risen — here is where you stopped", "r");
    if (!d) return { out: o.fail("No coffin found in this directory.").note('Seal one first:  aether coffin "what you were doing"').segs };
    o.t("  ").s("b", `Good morning. Sealed ${timeAgo(new Date(d.sealedAt))}`).nl(2).s("d", "  Last words  ").t(`"${d.note}"\n\n`).s("a", "  Where you stopped\n").t(`  ${d.summary.replace(/`/g, "")}\n\n`).s("g", "  Do this next\n");
    d.nextSteps.forEach((s, i) => o.t("  ").s("g", `${i + 1}.`).t(` ${s.replace(/`/g, "")}\n`));
    if (d.files.length) { o.nl().s("c", "  Files in flight\n"); d.files.slice(0, 8).forEach((f) => o.t("  ").s("d", "•").t(` ${f.file}`).s("d", `${f.line ? ":" + f.line : ""} — ${f.label}\n`)); }
    return { out: o.nl().rule().note("Now go build something hauntingly great.").segs };
  }

  private aetherHelp(): ExecResult {
    const o = new Out().hdr("AETHER", "seven commands · speak plainly or call one by name", "a");
    ([["coffin \"<note>\"", "freeze your context"], ["resurrect", "wake it again"], ["sweep", "find dead code"], ["exorcise", "find zombie dependencies"], ["whisper \"<error>\"", "translate an error"], ["oath \"<message>\"", "judge a commit message"], ["drift [--fix]", "compare .env files"], ["\"<anything in English>\"", "AETHER picks the command"]] as const)
      .forEach(([c, d]) => o.t("  ").s("a", pad("aether " + c, 34)).s("d", d).nl());
    return { out: o.segs };
  }

  private aether(args: string[]): ExecResult {
    if (!args.length) return this.aetherHelp();
    const [first, ...rest] = args;
    if (first === "--version" || first === "-V") return { out: new Out().t("3.0.0\n").segs };
    if (first === "--help" || first === "-h" || first === "help") return this.aetherHelp();
    if (first === "mcp") return { out: new Out().note("`aether mcp` starts an MCP server over stdio so Kiro can call these commands as tools.").note("It needs the CLI (npm link) — see the README and .kiro/settings/mcp.json.").segs };
    if (first === "whisper") return rest.length ? this.whisper(rest.join(" ")) : { out: new Out().warn('Usage: aether whisper "<error>"').segs };
    if (first === "oath") { const m = rest.filter((a) => !a.startsWith("--")).join(" "); return m ? this.oath(m) : { out: new Out().warn('Usage: aether oath "<commit message>"').segs }; }
    if (first === "sweep") return this.sweep();
    if (first === "exorcise") return this.exorcise(rest);
    if (first === "drift") return this.drift(rest);
    if (first === "resurrect") return this.resurrect();
    if (first === "coffin") return rest.length ? this.coffin(rest.join(" ")) : { out: new Out().warn('Usage: aether coffin "<what you were doing>"').segs };
    const words = first === "ask" ? rest : args;
    if (!words.length) return this.aetherHelp();
    const text = words.join(" "); const route = localRoute(text);
    const o = new Out().s("d", "  › Offline router (the CLI uses an AI model when NEBIUS_API_KEY is set).\n");
    if (!route) return { out: o.warn("AETHER couldn't map that to a command.").note(`Commands: ${ALL_COMMANDS.join(" · ")}`).segs };
    o.rule().t(`  ${route.explanation}\n  `).s("d", "routing → ").s("a", `aether ${route.command}`);
    if (route.params) o.s("d", ` "${route.params}"`);
    o.nl().rule();
    const p = route.params ?? text; let r: ExecResult;
    switch (route.command) {
      case "coffin": r = this.coffin(p); break;
      case "resurrect": r = this.resurrect(); break;
      case "whisper": r = this.whisper(p); break;
      case "oath": r = this.oath(p); break;
      case "sweep": r = this.sweep(); break;
      case "exorcise": r = this.exorcise([]); break;
      default: r = this.drift([]);
    }
    return { ...r, out: [...o.segs, ...r.out] };
  }

  // ───────────── plain shell ─────────────
  private ls(path?: string): ExecResult {
    const p = (path ?? "").replace(/^\.\/?/, "").replace(/\/$/, "");
    const seen = new Set<string>(); const o = new Out(); let any = false;
    Object.keys(this.S.vfs).sort().forEach((f) => {
      if (p && !f.startsWith(p + "/")) return;
      const rest = p ? f.slice(p.length + 1) : f; const seg = rest.split("/")[0]; const isDir = rest.includes("/");
      if (seen.has(seg)) return; seen.add(seg); any = true;
      o.s(isDir ? "c" : seg.startsWith(".") ? "d" : "", isDir ? seg + "/" : seg).t("  ");
    });
    return { out: any ? o.nl().segs : new Out().t(`ls: cannot access '${p}': No such file or directory\n`).segs };
  }

  private git(args: string[]): ExecResult {
    const S = this.S; const sub = args[0];
    if (sub === "status") {
      const ch = this.changes(); const staged = ch.filter((c) => c.staged), un = ch.filter((c) => !c.staged);
      const o = new Out().t("On branch ").s("c", "main").nl();
      if (!ch.length) return { out: o.t("nothing to commit, working tree clean\n").segs };
      if (staged.length) { o.t("\nChanges to be committed:\n"); staged.forEach((c) => o.s("g", `        ${pad(c.label + ":", 11)}${c.file}\n`)); }
      if (un.length) { o.t("\nChanges not staged for commit:\n"); un.forEach((c) => o.s("r", `        ${pad(c.label + ":", 11)}${c.file}\n`)); }
      return { out: o.segs };
    }
    if (sub === "add") { let n = 0; this.changes().forEach((c) => { if (!args[1] || args[1] === "." || args[1] === c.file) { S.staged[c.file] = S.vfs[c.file]; n++; } }); return { out: n ? [] : new Out().warn("Nothing to add.").segs }; }
    if (sub === "log") { const o = new Out(); S.commits.slice(0, 10).forEach((c) => o.s("a", c.sha).t(` ${c.msg}\n`)); return { out: o.segs }; }
    if (sub === "commit") {
      const mi = args.indexOf("-m");
      if (mi < 0 || !args[mi + 1]) return { out: new Out().warn('Usage: git commit -m "<message>"').segs };
      const msg = args[mi + 1];
      if (!args.includes("--no-verify")) {
        const j = this.judge(msg);
        if (!j.ok) return { out: [...j.out, ...new Out().note("The commit was blocked by the oath hook. (git commit --no-verify bypasses it.)").segs], reject: true };
      }
      return { out: this.doCommit(msg) };
    }
    return { out: new Out().warn("This sandbox supports: git status | add | commit | log").segs };
  }

  exec(line: string): ExecResult {
    line = line.trim(); if (!line) return { out: [] };
    const t = tokenize(line); const cmd = t[0];
    const rd = t.includes(">>") ? t.indexOf(">>") : t.indexOf(">"); const op = rd >= 0 ? t[rd] : null;
    let result: ExecResult;
    if (cmd === "clear") return { clear: true, out: [] };
    if (cmd === "help") {
      const o = new Out().s("b", "AETHER terminal").s("d", " — a real shell over an in-memory project (nothing leaves your browser)\n\n");
      o.t("  ").s("a", 'aether "save my work, I was fixing the reset token"\n').t("  ").s("a", "aether sweep").s("d", "  ·  ").s("a", "drift").s("d", "  ·  ").s("a", "exorcise").s("d", "  ·  ").s("a", 'whisper "<error>"').s("d", "  ·  ").s("a", 'oath "<msg>"\n');
      o.t("  ").s("a", "git status").s("d", "  ·  ").s("a", "git add .").s("d", "  ·  ").s("a", 'git commit -m "fix bug"').s("d", "   ← the oath hook is installed\n");
      o.t("  ").s("a", 'echo "// wip" >> src/logger.ts').s("d", "  ·  ").s("a", "cat <file>").s("d", "  ·  ").s("a", "ls").s("d", "  ·  ").s("a", "reset\n");
      result = { out: o.segs };
    } else if (cmd === "reset") { this.S = fresh(); result = { out: new Out().ok("The project was reset to its original state.").segs }; }
    else if (cmd === "pwd") result = { out: new Out().t("/home/you/demo-shop\n").segs };
    else if (cmd === "ls") result = this.ls(t[1]);
    else if (cmd === "cat") {
      const f = (t[1] ?? "").replace(/^\.\//, ""); const v = this.S.vfs[f];
      result = v !== undefined ? { out: new Out().t(v.endsWith("\n") ? v : v + "\n").segs } : { out: new Out().t(`cat: ${t[1] ?? ""}: No such file or directory\n`).segs };
    } else if (cmd === "echo") {
      const parts = op ? t.slice(1, rd) : t.slice(1); const text = parts.join(" ");
      if (op) {
        const target = (t[rd + 1] ?? "").replace(/^\.\//, "");
        if (!target || /(^|\/)\.\.(\/|$)/.test(target)) result = { out: new Out().warn(`echo: bad target ${op}`).segs };
        else {
          const prev = this.S.vfs[target] ?? "";
          this.S.vfs[target] = op === ">>" ? prev + (prev && !prev.endsWith("\n") ? "\n" : "") + text + "\n" : text + "\n";
          this.S.touch[target] = ++this.S.clock; result = { out: [] };
        }
      } else result = { out: new Out().t(text + "\n").segs };
    } else if (cmd === "git") result = this.git(t.slice(1));
    else if (cmd === "aether" || cmd === "luvsean") result = this.aether(t.slice(1));
    else result = { out: new Out().t(`bash: ${cmd}: command not found`).s("d", "   (type help)").nl().segs };
    this.save(); return result;
  }

  /** Tab completion: returns the completed line, or null. */
  complete(partial: string): string | null {
    const words = partial.split(/\s+/); const last = words[words.length - 1]; const first = words.length === 1;
    const cmds = ["aether", "git", "ls", "cat", "echo", "clear", "help", "reset", "pwd"];
    const sub = ["coffin", "resurrect", "whisper", "oath", "sweep", "exorcise", "drift", "mcp", "help"];
    const pool = first ? cmds : words[0] === "aether" && words.length === 2 ? sub : words[0] === "git" && words.length === 2 ? ["status", "add", "commit", "log"] : Object.keys(this.S.vfs);
    const hits = pool.filter((x) => x.startsWith(last));
    return hits.length === 1 ? [...words.slice(0, -1), hits[0]].join(" ") + (first || words.length === 2 ? " " : "") : null;
  }
}

// Scripted demos used by the tabs and chips: each starts from a clean project, then types real commands.
const EDIT = 'echo "// TODO: expire token after 15 min" >> src/auth/UserController.php';
const COFFIN = 'aether coffin "fixing password reset token expiry"';
export const MACROS: Record<string, string[]> = {
  ask: [EDIT, 'aether "save my work, I was fixing the reset token"'],
  coffin: [EDIT, COFFIN],
  resurrect: [EDIT, COFFIN, "aether resurrect"],
  sweep: ["aether sweep"],
  exorcise: ["aether exorcise"],
  whisper: ['aether whisper "Call to undefined method App\\Models\\User::getAttributes()"'],
  oath: [EDIT, "git add .", 'git commit -m "fix bug"'],
  drift: ["aether drift", "aether drift --fix"],
};
