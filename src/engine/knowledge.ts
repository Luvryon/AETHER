/**
 * Project Knowledge Graph — P8 Advanced Codebase Intelligence.
 * Deterministic, offline-first, incremental. Builds on ProjectContext.
 * Shared by CLI, MCP, server, agents. No printing, no network.
 */
import * as fs from "fs";
import * as path from "path";
import { ProjectContext, Hit, tokenize } from "./context";
import { lineOf, escapeRegExp } from "../core/util";

export type NodeKind = "file" | "directory" | "module" | "symbol" | "config" | "test";
export type EdgeKind = "contains" | "imports" | "exports" | "defines" | "references" | "depends_on" | "tests" | "configures";
export type Confidence = "resolved" | "unresolved" | "heuristic";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  file?: string;
  line?: number;
  meta?: Record<string, string | number | boolean>;
}

export interface GraphEdge {
  id: string;
  kind: EdgeKind;
  from: string;
  to: string;
  confidence: Confidence;
  evidence?: string;
  loc?: { file: string; line: number };
}

export interface Reference {
  name: string;
  file: string;
  line: number;
  kind: "definition" | "reference" | "import";
  confidence: Confidence;
  evidence: string;
}

export interface ImpactReport {
  changed: string[];
  direct: string[];
  indirect: string[];
  dependents: string[];
  relatedTests: string[];
  configHints: string[];
  evidence: string[];
  confidence: "high" | "medium" | "low";
  notes: string[];
}

export interface SearchResult extends Hit {
  symbols?: { name: string; kind: string; line: number }[];
  graphHints?: string[];
}

function nodeId(kind: NodeKind, key: string): string {
  return `${kind}:${key}`;
}
function edgeId(kind: EdgeKind, from: string, to: string): string {
  return `${kind}:${from}->${to}`;
}
function isTestFile(rel: string): boolean {
  const base = path.posix.basename(rel).toLowerCase();
  const dir = path.posix.dirname(rel).toLowerCase();
  return (
    /(^|\/)(test|tests|__tests__|spec)(\/|$)/.test(rel) ||
    /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(base) ||
    /^test_/.test(base) ||
    /_test\.(py|go|rs)$/.test(base) ||
    dir.includes("__tests__") ||
    dir.endsWith("/test") ||
    dir.endsWith("/tests")
  );
}
function candidateSourceForTest(testRel: string, allFiles: Set<string>): string[] {
  const base = path.posix.basename(testRel);
  const dir = path.posix.dirname(testRel);
  const candidates: string[] = [];
  const m = base.match(/^(.+)\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/);
  if (m) {
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]) {
      const c = path.posix.join(dir, m[1] + ext);
      if (allFiles.has(c)) candidates.push(c);
      const p = path.posix.join(path.posix.dirname(dir), m[1] + ext);
      if (allFiles.has(p)) candidates.push(p);
    }
  }
  const py = base.match(/^test_(.+)\.py$/);
  if (py) {
    const c = path.posix.join(dir, py[1] + ".py");
    if (allFiles.has(c)) candidates.push(c);
  }
  return [...new Set(candidates)];
}
function findSymbolUsages(text: string, name: string): { line: number; evidence: string }[] {
  if (!name || name.length < 2) return [];
  const re = new RegExp(`\\b${escapeRegExp(name)}\\b`, "g");
  const out: { line: number; evidence: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const line = lineOf(text, m.index);
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    const lineEnd = text.indexOf("\n", m.index);
    const snippet = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim().slice(0, 120);
    out.push({ line, evidence: snippet });
    if (out.length >= 40) break;
  }
  return out;
}

export class KnowledgeGraph {
  readonly root: string;
  nodes = new Map<string, GraphNode>();
  edges = new Map<string, GraphEdge>();
  private edgesFromFile = new Map<string, string[]>();
  private ctx: ProjectContext | null = null;
  private fileSet = new Set<string>();

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  static fromContext(ctx: ProjectContext): KnowledgeGraph {
    const g = new KnowledgeGraph(ctx.summary.root);
    g.ctx = ctx;
    g.rebuildFromContext(ctx);
    return g;
  }

  static build(root: string, opts: { maxFiles?: number } = {}): KnowledgeGraph {
    const ctx = ProjectContext.build(root, opts);
    return KnowledgeGraph.fromContext(ctx);
  }

  get context(): ProjectContext | null {
    return this.ctx;
  }

  private addNode(n: GraphNode): void {
    if (!this.nodes.has(n.id)) this.nodes.set(n.id, n);
  }

  private addEdge(e: GraphEdge): void {
    if (this.edges.has(e.id)) return;
    this.edges.set(e.id, e);
    const origin = e.loc?.file ?? (e.from.startsWith("file:") ? e.from.slice(5) : undefined);
    if (origin) {
      const list = this.edgesFromFile.get(origin) ?? [];
      list.push(e.id);
      this.edgesFromFile.set(origin, list);
    }
  }

  private removeEdgesFromFile(rel: string): void {
    const ids = this.edgesFromFile.get(rel) ?? [];
    for (const id of ids) this.edges.delete(id);
    this.edgesFromFile.delete(rel);
    for (const [id, n] of [...this.nodes]) {
      if (n.kind === "symbol" && n.file === rel) this.nodes.delete(id);
    }
  }

  rebuildFromContext(ctx: ProjectContext): void {
    this.ctx = ctx;
    this.nodes.clear();
    this.edges.clear();
    this.edgesFromFile.clear();
    this.fileSet = new Set(ctx.files.map((f) => f.rel));

    const dirs = new Set<string>();
    for (const f of ctx.files) {
      this.addNode({
        id: nodeId("file", f.rel),
        kind: "file",
        label: f.rel,
        file: f.rel,
        meta: { ext: f.ext, bytes: f.bytes, lines: f.lines },
      });
      let d = path.posix.dirname(f.rel);
      while (d && d !== ".") {
        dirs.add(d);
        d = path.posix.dirname(d);
      }
      if (isTestFile(f.rel)) {
        this.addNode({ id: nodeId("test", f.rel), kind: "test", label: f.rel, file: f.rel });
      }
    }
    for (const d of dirs) {
      this.addNode({ id: nodeId("directory", d), kind: "directory", label: d });
    }
    for (const f of ctx.files) {
      const parent = path.posix.dirname(f.rel);
      if (parent && parent !== ".") {
        this.addEdge({
          id: edgeId("contains", nodeId("directory", parent), nodeId("file", f.rel)),
          kind: "contains",
          from: nodeId("directory", parent),
          to: nodeId("file", f.rel),
          confidence: "resolved",
        });
      }
    }

    for (const s of ctx.symbols) {
      const sid = nodeId("symbol", `${s.file}#${s.name}@${s.line}`);
      this.addNode({
        id: sid,
        kind: "symbol",
        label: s.name,
        file: s.file,
        line: s.line,
        meta: { kind: s.kind },
      });
      this.addEdge({
        id: edgeId("defines", nodeId("file", s.file), sid),
        kind: "defines",
        from: nodeId("file", s.file),
        to: sid,
        confidence: "resolved",
        loc: { file: s.file, line: s.line },
        evidence: `${s.kind} ${s.name}`,
      });
    }

    for (const [from, targets] of Object.entries(ctx.imports)) {
      for (const to of targets) {
        const conf: Confidence = this.fileSet.has(to) ? "resolved" : "unresolved";
        this.addEdge({
          id: edgeId("imports", nodeId("file", from), nodeId("file", to)),
          kind: "imports",
          from: nodeId("file", from),
          to: nodeId("file", to),
          confidence: conf,
          evidence: conf === "resolved" ? `imports ${to}` : `unresolved import target ${to}`,
          loc: { file: from, line: 1 },
        });
        this.addEdge({
          id: edgeId("depends_on", nodeId("file", from), nodeId("file", to)),
          kind: "depends_on",
          from: nodeId("file", from),
          to: nodeId("file", to),
          confidence: conf,
        });
      }
    }

    for (const f of ctx.files) {
      if (!isTestFile(f.rel)) continue;
      const sources = candidateSourceForTest(f.rel, this.fileSet);
      for (const src of sources) {
        this.addEdge({
          id: edgeId("tests", nodeId("test", f.rel), nodeId("file", src)),
          kind: "tests",
          from: nodeId("test", f.rel),
          to: nodeId("file", src),
          confidence: "heuristic",
          evidence: `test naming convention links ${f.rel} → ${src}`,
        });
      }
      for (const dep of ctx.imports[f.rel] ?? []) {
        if (!isTestFile(dep)) {
          this.addEdge({
            id: edgeId("tests", nodeId("test", f.rel), nodeId("file", dep)),
            kind: "tests",
            from: nodeId("test", f.rel),
            to: nodeId("file", dep),
            confidence: "heuristic",
            evidence: `test imports ${dep}`,
          });
        }
      }
    }

    try {
      if (fs.existsSync(path.join(this.root, "package.json"))) {
        this.addNode({
          id: nodeId("config", "package.json"),
          kind: "config",
          label: "package.json",
          file: "package.json",
        });
      }
    } catch {
      /* ignore */
    }
  }

  update(changedRels: string[]): void {
    if (!this.ctx) {
      this.rebuildFromContext(ProjectContext.build(this.root));
      return;
    }
    const fresh = ProjectContext.build(this.root, { maxFiles: this.ctx.summary.fileCount + 100 });
    this.ctx = fresh;
    this.fileSet = new Set(fresh.files.map((f) => f.rel));
    for (const rel of changedRels) {
      this.removeEdgesFromFile(rel);
      if (!this.fileSet.has(rel)) {
        this.nodes.delete(nodeId("file", rel));
        this.nodes.delete(nodeId("test", rel));
      }
    }
    this.rebuildFromContext(fresh);
  }

  dependentsOf(rel: string): string[] {
    return this.ctx?.dependents[rel] ?? [];
  }
  importsOf(rel: string): string[] {
    return this.ctx?.imports[rel] ?? [];
  }

  findReferences(name: string, opts: { file?: string; max?: number } = {}): Reference[] {
    if (!this.ctx) return [];
    const max = opts.max ?? 50;
    const refs: Reference[] = [];
    const lower = name.toLowerCase();
    for (const s of this.ctx.symbols) {
      if (s.name === name || s.name.toLowerCase() === lower) {
        if (opts.file && s.file !== opts.file) continue;
        refs.push({
          name: s.name,
          file: s.file,
          line: s.line,
          kind: "definition",
          confidence: "resolved",
          evidence: `${s.kind} definition`,
        });
      }
    }
    for (const f of this.ctx.files) {
      if (opts.file && f.rel === opts.file) continue;
      const text = this.ctx.text(f.rel);
      if (!text) continue;
      for (const u of findSymbolUsages(text, name)) {
        refs.push({
          name,
          file: f.rel,
          line: u.line,
          kind: "reference",
          confidence: "heuristic",
          evidence: u.evidence,
        });
        if (refs.length >= max) return refs;
      }
    }
    return refs.slice(0, max);
  }

  search(query: string, k = 10): SearchResult[] {
    if (!this.ctx) return [];
    const base = this.ctx.retrieve(query, k * 2) as SearchResult[];
    const tokens = tokenize(query);
    for (const h of base) {
      h.symbols = this.ctx.symbols
        .filter((s) => s.file === h.rel && tokens.some((t) => s.name.toLowerCase().includes(t)))
        .map((s) => ({ name: s.name, kind: s.kind, line: s.line }))
        .slice(0, 5);
      h.graphHints = [];
      const deps = this.dependentsOf(h.rel);
      if (deps.length) h.graphHints.push(`${deps.length} dependent file(s)`);
      const imps = this.importsOf(h.rel);
      if (imps.length) h.graphHints.push(`imports ${imps.length} module(s)`);
      for (const s of this.ctx.symbols) {
        if (s.file === h.rel && tokens.some((t) => s.name.toLowerCase() === t)) {
          h.score += 3;
          if (!h.reasons.includes(`exact symbol ${s.name}`)) h.reasons.push(`exact symbol ${s.name}`);
        }
      }
    }
    return base.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel)).slice(0, k);
  }

  impactOf(changed: string[]): ImpactReport {
    const direct = new Set<string>();
    const indirect = new Set<string>();
    const dependents = new Set<string>();
    const relatedTests = new Set<string>();
    const configHints = new Set<string>();
    const evidence: string[] = [];
    let unresolved = 0;
    const normalized = changed.map((c) => c.replace(/\\/g, "/"));
    for (const c of normalized) direct.add(c);

    for (const c of [...direct]) {
      for (const d of this.dependentsOf(c)) {
        dependents.add(d);
        evidence.push(`${d} imports ${c}`);
      }
      for (const e of this.edges.values()) {
        if (e.kind === "tests" && e.to === nodeId("file", c)) {
          const testFile = e.from.replace(/^test:/, "");
          relatedTests.add(testFile);
          evidence.push(e.evidence ?? `test link ${testFile} → ${c}`);
        }
      }
    }
    for (const d of [...dependents]) {
      for (const d2 of this.dependentsOf(d)) {
        if (!direct.has(d2) && !dependents.has(d2)) {
          indirect.add(d2);
          evidence.push(`${d2} transitively depends on changed files via ${d}`);
        }
      }
    }
    if (normalized.some((c) => c === "package.json" || c.endsWith("/package.json"))) {
      configHints.add("package.json");
      evidence.push("package.json changed — dependency and script impact possible");
    }
    for (const e of this.edges.values()) {
      if (e.kind === "imports" && e.confidence === "unresolved") {
        const fromFile = e.from.replace(/^file:/, "");
        if (direct.has(fromFile) || dependents.has(fromFile)) unresolved++;
      }
    }
    const total = direct.size + dependents.size + indirect.size;
    let confidence: ImpactReport["confidence"] = "high";
    if (unresolved > 0 || indirect.size > dependents.size) confidence = "medium";
    if (total === 0 || unresolved > 5) confidence = "low";
    const notes: string[] = [
      "Impact is derived from the static import graph and heuristic test links.",
      "Dynamic calls, string-based requires, and untyped languages may be under-counted.",
    ];
    if (unresolved) notes.push(`${unresolved} unresolved import edge(s) touch the impact set.`);
    if (!this.ctx) notes.push("No ProjectContext available; results are minimal.");
    return {
      changed: normalized,
      direct: [...direct].sort(),
      indirect: [...indirect].sort(),
      dependents: [...dependents].sort(),
      relatedTests: [...relatedTests].sort(),
      configHints: [...configHints].sort(),
      evidence: evidence.slice(0, 40),
      confidence,
      notes,
    };
  }

  summary(): {
    nodeCount: number;
    edgeCount: number;
    files: number;
    symbols: number;
    importEdges: number;
    testLinks: number;
    unresolvedImports: number;
  } {
    let importEdges = 0;
    let testLinks = 0;
    let unresolvedImports = 0;
    for (const e of this.edges.values()) {
      if (e.kind === "imports") {
        importEdges++;
        if (e.confidence === "unresolved") unresolvedImports++;
      }
      if (e.kind === "tests") testLinks++;
    }
    let symbols = 0;
    for (const n of this.nodes.values()) if (n.kind === "symbol") symbols++;
    return {
      nodeCount: this.nodes.size,
      edgeCount: this.edges.size,
      files: this.fileSet.size,
      symbols,
      importEdges,
      testLinks,
      unresolvedImports,
    };
  }
}

export function buildIntelligence(
  root: string,
  opts: { maxFiles?: number } = {}
): { context: ProjectContext; graph: KnowledgeGraph } {
  const context = ProjectContext.build(root, opts);
  const graph = KnowledgeGraph.fromContext(context);
  return { context, graph };
}
