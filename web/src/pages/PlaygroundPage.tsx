import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { playgroundPage as c } from "../content";
import { gsap } from "../lib/gsap";
import { Stage } from "../components/Stage";
import { Words } from "../components/Words";
import { SegView } from "../components/SegView";
import { Claws, type ClawsHandle } from "../components/Claws";
import { Out } from "../shell/out";
import { localWhisper } from "@core/whisper";
import { validateCommit, suggestFromFiles } from "@core/oath";
import { parseEnv, analyzeDrift, buildExample, type EnvFile } from "@core/drift";
import { analyzeFiles } from "@core/sweep";
import type { SourceFile } from "@core/types";

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const SWEEP_SAMPLE = "// ---- src/tax.ts ----\nexport function calculateTax(amount: number) { return amount * 0.11; }\nexport function formatPrice(n: number) { return `Rp ${n}`; }\nfunction legacyDiscount(x: number) { return x * 0.9; }\n\n// ---- src/index.ts ----\nimport { formatPrice } from \"./tax\";\nconsole.log(formatPrice(42));\n\n// ---- src/orphan.ts ----\nexport const nobodyImportsMe = 1;\n";

const ALTARS = [
  { id: "whisper", sub: "error translator" },
  { id: "oath", sub: "commit judge" },
  { id: "drift", sub: "config drift" },
  { id: "sweep", sub: "dead code hunter" },
] as const;
type AltarId = (typeof ALTARS)[number]["id"];

export function PlaygroundPage() {
  const [tab, setTab] = useState<AltarId>("whisper");
  const [err, setErr] = useState("Call to undefined method App\\Models\\User::getAttributes()");
  const [msg, setMsg] = useState("fix bug");
  const [changed, setChanged] = useState("src/auth/UserController.php\nsrc/auth/ResetToken.php");
  const [ex, setEx] = useState("APP_KEY=\nPORT=3000");
  const [prod, setProd] = useState("APP_KEY=base64:Zm9vYmFy\nPORT=3000\nSTRIPE_SECRET=sk_live_abcdefghijklmnop");
  const [local, setLocal] = useState("APP_KEY=local\nDB_URL=postgres://localhost/dev");
  const [code, setCode] = useState(SWEEP_SAMPLE);
  const claws = useRef<ClawsHandle>(null);
  const panel = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      gsap.matchMedia().add("(prefers-reduced-motion: no-preference)", () => {
        gsap.timeline({ defaults: { ease: "power3.out" } })
          .from(".page-h1 .h1-word", { yPercent: 115, rotate: 3, duration: 0.8, stagger: 0.07 })
          .from(".lede", { y: 20, opacity: 0, duration: 0.6 }, "-=0.45")
          .from(".altars .altar", { y: 12, opacity: 0, duration: 0.4, stagger: 0.06 }, "-=0.3")
          .from(".pg-panel", { y: 36, opacity: 0, duration: 0.6, stagger: 0.1 }, "-=0.3");
      });
    }, root);
    return () => ctx.revert();
  }, []);

  const whisperOut = useMemo(() => {
    const t = err.trim(); const o = new Out();
    if (!t) return o.s("d", "Paste an error on the left.").segs;
    const r = localWhisper(t);
    if (!r) return o.warn("This error is not in the built-in list yet.").note("The CLI can send it to an AI model when NEBIUS_API_KEY is set.").segs;
    return o.s("c", "What happened\n").t(`${r.cause}\n\n`).s("g", "How to fix it\n").t(`${r.fix}\n`).segs;
  }, [err]);

  const verdict = useMemo(() => validateCommit(msg), [msg]);
  const oathOut = useMemo(() => {
    const o = new Out();
    if (verdict.passed) return o.ok("The spirits accept your oath.", `  "${msg}"`).segs;
    const files = changed.split("\n").map((s) => s.trim()).filter(Boolean).map((file) => ({ file, status: "M" }));
    o.s("r", "The Code Spirits are displeased.\n").s("r", `   "${msg}" is not an acceptable sacrifice.\n`).s("d", `   Reason: ${verdict.reason}\n\n`).s("a", "The spirits offer these instead:\n\n");
    suggestFromFiles(msg, files).forEach((s, i) => o.s("a", `[${i + 1}] `).t(`${s}\n`));
    return o.segs;
  }, [msg, changed, verdict]);

  const driftOut = useMemo(() => {
    const files: EnvFile[] = ([[".env.example", ex], [".env.production", prod], [".env.local", local]] as const).map(([name, text]) => ({ name, keys: parseEnv(text) }));
    const r = analyzeDrift(files, files[0], new Map()); const keys = [...r.union].sort(); const w = Math.max(14, ...keys.map((k) => k.length)) + 2;
    const o = new Out().s("d", pad("VARIABLE", w) + pad("example", 12) + pad("production", 12) + "local\n");
    keys.forEach((k) => { o.t(pad(k, w)); files.forEach((f) => o.s(f.keys.has(k) ? "g" : "r", f.keys.has(k) ? "●" : "○").t(" ".repeat(11))); o.nl(); });
    o.nl();
    if (!r.unique.length) o.ok("No drift. Every environment agrees.");
    r.unique.forEach((i) => (i.level === "error" ? o.fail(i.msg) : o.warn(i.msg)));
    return o.nl().s("d", "Values are never shown. Secret-looking values are flagged.\n").segs;
  }, [ex, prod, local]);

  const sweepOut = useMemo(() => {
    const files: SourceFile[] = []; let cur: SourceFile | null = null;
    for (const l of code.split("\n")) {
      const m = l.match(/^\s*(?:\/\/|#)\s*-{2,}\s*(\S+?)\s*-{2,}\s*$/);
      if (m) { cur = { rel: m[1], ext: (m[1].match(/\.[A-Za-z]+$/)?.[0] ?? "").toLowerCase(), text: "" }; files.push(cur); } else if (cur) cur.text += l + "\n";
    }
    const o = new Out();
    if (!files.length) return o.warn("Add at least one file header, for example // ---- src/a.ts ----").segs;
    const r = analyzeFiles(files, null, { orphans: true });
    o.s("d", `Scanned ${r.scanned} files · tracing references across everything you pasted\n\n`);
    if (!r.items.length) return o.ok("The graveyard is empty.").segs;
    let last = "";
    r.items.forEach((i) => {
      if (i.file !== last) { o.s("c", `${i.file}\n`); last = i.file; }
      o.t("  ").s(i.confidence === "high" ? "r" : "a", `[${i.confidence}]`).s("d", ` L${i.line}  `).t(i.kind === "file" ? "orphan file" : `${i.kind} ${i.name}()`).nl().s("d", `      ${i.why}\n`);
    });
    const hi = r.items.filter((i) => i.confidence === "high").length;
    return o.nl().t(`${hi} high-confidence · ${r.items.length - hi} medium-confidence candidates\n`).segs;
  }, [code]);

  const prevRejected = useRef(false);
  const rejected = tab === "oath" && !verdict.passed;
  if (rejected && !prevRejected.current) queueMicrotask(() => {
    claws.current?.slash();
    const p = panel.current; if (p && !matchMedia("(prefers-reduced-motion: reduce)").matches) { p.classList.remove("bleed"); void p.offsetWidth; p.classList.add("bleed"); }
  });
  prevRejected.current = rejected;

  const out = { whisper: whisperOut, oath: oathOut, drift: driftOut, sweep: sweepOut }[tab];
  const generate = () => {
    const known = new Map<string, string>(); const existing = parseEnv(ex); const missing: string[] = [];
    [prod, local].map(parseEnv).forEach((m) => m.forEach((v, k) => { if (!known.has(k) || (!known.get(k) && v)) known.set(k, v); if (!existing.has(k) && !missing.includes(k)) missing.push(k); }));
    setEx(buildExample(ex.trim() ? ex : null, missing.sort(), known));
  };

  return (
    <div className="page sub" ref={root}>
      <Stage />
      <div className="wrap pagehead">
        <h1 className="page-h1"><Words text={c.h1} /></h1>
        <p className="lede">{c.lede}</p>
        <div className="altars" role="tablist" aria-label="Commands">
          {ALTARS.map((a) => (
            <button key={a.id} type="button" role="tab" className="altar" aria-selected={tab === a.id} onClick={() => setTab(a.id)}>{a.id}<small>{a.sub}</small></button>
          ))}
        </div>
        <div className="pg-grid">
          <section className="pg-panel" aria-label="Input">
            <h2><span>{{ whisper: "paste an error", oath: "write a commit message", drift: "paste your .env files", sweep: "paste your code" }[tab]}</span><span>input</span></h2>
            {tab === "whisper" && (<><label htmlFor="w">Error message or stack trace</label><textarea id="w" className="tall" spellCheck={false} value={err} onChange={(e) => setErr(e.target.value)} />
              <p className="hint">Try: {["TypeError: Cannot read properties of undefined (reading 'map')", "Error: listen EADDRINUSE: address already in use :::3000", "ModuleNotFoundError: No module named 'requests'", "npm ERR! code ERESOLVE"].map((s, i) => <button key={i} type="button" className="linklike" onClick={() => setErr(s)}>{s.split(":")[0].split(" ")[0]}</button>)}</p></>)}
            {tab === "oath" && (<><label htmlFor="m">Commit message</label><input id="m" type="text" autoComplete="off" spellCheck={false} value={msg} onChange={(e) => setMsg(e.target.value)} />
              <label htmlFor="f">Changed files, one per line (optional)</label><textarea id="f" spellCheck={false} value={changed} onChange={(e) => setChanged(e.target.value)} />
              <p className="hint">Try: <button type="button" className="linklike" onClick={() => setMsg("fix: resolve null pointer in AuthController when session expires")}>a good one</button> <button type="button" className="linklike" onClick={() => setMsg("wip")}>wip</button> <button type="button" className="linklike" onClick={() => setMsg("update")}>update</button></p></>)}
            {tab === "drift" && (<><label htmlFor="e1">.env.example</label><textarea id="e1" spellCheck={false} value={ex} onChange={(e) => setEx(e.target.value)} />
              <label htmlFor="e2">.env.production</label><textarea id="e2" spellCheck={false} value={prod} onChange={(e) => setProd(e.target.value)} />
              <label htmlFor="e3">.env.local</label><textarea id="e3" spellCheck={false} value={local} onChange={(e) => setLocal(e.target.value)} />
              <button type="button" className="btn primary gen" onClick={generate}>Generate a safe .env.example</button></>)}
            {tab === "sweep" && (<><label htmlFor="c">Files, separated by a line like // ---- path/to/file.ts ----</label><textarea id="c" className="tall" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
              <p className="hint">JavaScript, TypeScript, Python and PHP. Every reference is traced across all pasted files.</p></>)}
          </section>
          <section className="pg-panel out-panel" ref={panel} aria-label="Output">
            <h2><span>aether {tab}</span><span>live</span></h2>
            <SegView className="out" segs={out} />
            <Claws ref={claws} />
          </section>
        </div>
      </div>
    </div>
  );
}
