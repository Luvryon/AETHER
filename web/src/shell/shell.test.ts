import { describe, it, expect } from "vitest";
import { Shell, tokenize, MACROS } from "./shell";
import type { Seg } from "./out";

const text = (r: { out: Seg[] }) => r.out.map((s) => s.t).join("");
const fresh = () => new Shell();

describe("browser shell (runs the same engines as the CLI)", () => {
  it("tokenizes quotes, escapes and redirects like a shell", () => {
    expect(tokenize('echo "a b" >> src/x.ts')).toEqual(["echo", "a b", ">>", "src/x.ts"]);
    expect(tokenize("aether whisper 'Call to App\\Models\\User'")).toEqual(["aether", "whisper", "Call to App\\Models\\User"]);
  });

  it("edit → status → coffin → resurrect round-trips with the exact edited line", () => {
    const sh = fresh();
    sh.exec('echo "// wip" >> src/logger.ts');
    expect(text(sh.exec("git status"))).toMatch(/modified:\s+src\/logger\.ts/);
    expect(text(sh.exec('aether coffin "fixing logger"'))).toMatch(/coffin is sealed/);
    const r = text(sh.exec("aether resurrect"));
    expect(r).toMatch(/fixing logger/);
    expect(r).toMatch(/src\/logger\.ts:\d+/);
  });

  it("the oath hook rejects a weak commit and accepts a specific one", () => {
    const sh = fresh();
    sh.exec('echo "// x" >> src/logger.ts'); sh.exec("git add .");
    const bad = sh.exec('git commit -m "fix bug"');
    expect(bad.reject).toBe(true);
    expect(text(bad)).toMatch(/not an acceptable sacrifice/);
    expect(text(sh.exec('git commit -m "fix(logger): suppress duplicate warn output"'))).toMatch(/1 file changed/);
    expect(text(sh.exec("git log"))).toMatch(/suppress duplicate warn/);
  });

  it("sweep, exorcise and drift analyse the demo project with the real engines", () => {
    const sh = fresh();
    expect(text(sh.exec("aether sweep"))).toMatch(/legacyDebug/);
    expect(text(sh.exec("aether exorcise"))).toMatch(/moment/);
    expect(text(sh.exec("aether drift"))).toMatch(/STRIPE_SECRET exists in \.env\.production but is missing from \.env\.example/);
  });

  it("drift --fix writes a .env.example with every secret blanked", () => {
    const sh = fresh();
    sh.exec("aether drift --fix");
    const ex = text(sh.exec("cat .env.example"));
    expect(ex).toMatch(/STRIPE_SECRET=\n/);
    expect(ex).not.toMatch(/sk_live/);
  });

  it("natural language routes to the right command", () => {
    const sh = fresh();
    expect(text(sh.exec('aether "scan for dead code"'))).toMatch(/routing → aether sweep/);
    expect(text(sh.exec('aether "compare my env files"'))).toMatch(/routing → aether drift/);
  });

  it("every scripted macro runs without throwing and prints something", () => {
    for (const [name, cmds] of Object.entries(MACROS)) {
      const sh = fresh(); sh.reset();
      const outs = cmds.map((c) => text(sh.exec(c)));
      expect(outs.join("").length, name).toBeGreaterThan(20);
    }
  });

  it("output is data, never markup: hostile input stays inert text", () => {
    const sh = fresh();
    const r = sh.exec("echo '<img src=x onerror=alert(1)>'");
    expect(r.out.every((s) => typeof s.t === "string" && typeof s.c === "string")).toBe(true);
    expect(text(r)).toContain("<img src=x onerror=alert(1)>");
    expect(text(sh.exec("foo"))).toMatch(/command not found/);
  });

  it("refuses path traversal on redirects", () => {
    const sh = fresh();
    expect(text(sh.exec('echo x >> ../../etc/passwd'))).toMatch(/bad target/);
  });

  it("recovers from corrupt persisted state", () => {
    const store = new Map<string, string>([["aether-term-v2", '{"vfs":5,"base":null}']]);
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as unknown as Storage;
    const sh = new Shell(storage);
    expect(text(sh.exec("ls"))).toMatch(/package\.json/);
  });
});
