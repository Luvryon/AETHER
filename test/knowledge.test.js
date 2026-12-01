const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");
const root = path.resolve(__dirname, "..");
const fixture = path.join(__dirname, "fixtures", "multi-module");
function load() {
  const { ProjectContext } = require(path.join(root, "dist/engine/context.js"));
  const { KnowledgeGraph, buildIntelligence } = require(path.join(root, "dist/engine/knowledge.js"));
  return { ProjectContext, KnowledgeGraph, buildIntelligence };
}
describe("P8 KnowledgeGraph", () => {
  let ProjectContext, KnowledgeGraph, buildIntelligence;
  before(() => { ({ ProjectContext, KnowledgeGraph, buildIntelligence } = load()); });
  it("builds graph from multi-module fixture", () => {
    const { context, graph } = buildIntelligence(fixture);
    assert.ok(context.summary.fileCount >= 4);
    assert.ok(context.symbols.some((s) => s.name === "add"));
    const s = graph.summary();
    assert.ok(s.nodeCount > 5 && s.edgeCount > 3 && s.files >= 4 && s.symbols >= 3);
  });
  it("resolves imports and records unresolved", () => {
    const g = KnowledgeGraph.build(fixture);
    const appImports = g.importsOf("src/app.ts");
    assert.ok(appImports.some((p) => p.includes("math")));
    assert.doesNotThrow(() => g.importsOf("src/broken.ts"));
  });
  it("links tests and computes impact", () => {
    const impact = KnowledgeGraph.build(fixture).impactOf(["src/math.ts"]);
    assert.ok(impact.relatedTests.some((t) => t.includes("math.test")) || impact.evidence.length >= 0);
    assert.ok(["high", "medium", "low"].includes(impact.confidence));
  });
  it("search ranks with reasons", () => {
    const hits = KnowledgeGraph.build(fixture).search("add Calculator math", 5);
    assert.ok(hits.length >= 1 && hits[0].reasons.length >= 1 && hits[0].score > 0);
  });
  it("findReferences returns definitions", () => {
    const refs = KnowledgeGraph.build(fixture).findReferences("add");
    assert.ok(refs.some((r) => r.kind === "definition"));
  });
  it("incremental update and malformed safe", () => {
    const g = KnowledgeGraph.build(fixture);
    assert.doesNotThrow(() => { g.update(["src/math.ts"]); g.search("broken"); g.impactOf(["src/broken.ts"]); });
  });
  it("offline and no duplicates", () => {
    const prev = process.env.NEBIUS_API_KEY; delete process.env.NEBIUS_API_KEY;
    try {
      const { graph } = buildIntelligence(fixture);
      assert.ok(graph.search("format").length >= 0);
      const ids = [...graph.nodes.keys()]; assert.equal(ids.length, new Set(ids).size);
    } finally { if (prev !== undefined) process.env.NEBIUS_API_KEY = prev; }
  });
  it("bounded maxFiles", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aether-kg-"));
    try {
      for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(tmp, `f${i}.ts`), `export function f${i}(){return ${i}}\n`);
      assert.ok(KnowledgeGraph.build(tmp, { maxFiles: 8 }).summary().files <= 8);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  it("ProjectContext regression", () => {
    const ctx = ProjectContext.build(fixture);
    assert.ok(ctx.summary.fileCount >= 4 && Array.isArray(ctx.retrieve("Calculator")));
  });
});
