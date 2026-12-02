import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createApi, isLoopbackUrl, ApiError, type Api, type Approval, type GitStatus, type Health, type MemoryInfo, type RunDetail, type RunRow } from "../lib/aetherApi";
import "../styles/dashboard.css";

const VITE_PORTS = new Set(["5173", "5174", "5175", "5176", "5177", "4173"]);
const DEFAULT_URL = typeof window !== "undefined" && /^(127\.0\.0\.1|localhost)$/.test(window.location.hostname) && window.location.protocol === "http:" && window.location.port && !VITE_PORTS.has(window.location.port) ? window.location.origin : "http://127.0.0.1:7777";
const STEP_GLYPH: Record<string, string> = { done: "✔", running: "◌", failed: "✖", pending: "·", skipped: "–" };
const AGENT_GLYPH: Record<string, string> = { investigator: "🔎", planner: "🗺", implementer: "🔨", tester: "🧪", security: "🛡", engine: "⚙" };
const tone = (s: string): string => (s === "verified" || s === "applied" || s === "approved" ? "ok" : ["failed", "error", "blocked", "denied", "declined", "refused"].includes(s) ? "bad" : "warn");

function DiffView({ text }: { text: string }) {
  return <pre className="dash-diff" aria-label="Patch">{text.split("\n").map((l, i) => <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : undefined}>{l}{"\n"}</span>)}</pre>;
}

function ApprovalCard({ a, onDecide }: { a: Approval; onDecide: (id: string, d: "approve" | "deny") => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <li className={`dash-approval risk-${a.risk}`}>
      <div className="row"><b>{a.summary}</b><span className={`badge ${a.risk === "high" ? "bad" : a.risk === "medium" ? "warn" : "ok"}`}>{a.risk} risk</span></div>
      <pre>{a.preview}</pre>
      <ul className="reasons">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <div className="row">
        {a.risk === "high" && !confirm
          ? <button className="btn" onClick={() => setConfirm(true)}>Approve…</button>
          : <button className="btn primary" onClick={() => onDecide(a.id, "approve")}>{a.risk === "high" ? `Yes, ${a.kind.replace("git.", "")} now` : "Approve"}</button>}
        <button className="btn ghost" onClick={() => onDecide(a.id, "deny")}>Deny</button>
      </div>
    </li>
  );
}

function RunView({ run, api }: { run: RunDetail; api: Api }) {
  const [diff, setDiff] = useState<string | null>(null); const [report, setReport] = useState<string | null>(null); const [audit, setAudit] = useState<{ ok: boolean; count: number } | null>(null); const [showTools, setShowTools] = useState(false);
  useEffect(() => { setDiff(null); setReport(null); setAudit(null); }, [run.runId]);
  const events = (run.events ?? []).filter((e) => showTools || (e.type !== "tool" && e.type !== "phase"));
  return (
    <div className="dash-run">
      <div className="row"><h3>{run.request}</h3><span className={`badge ${tone(run.status)}`}>{run.status}</span></div>
      {run.statusReason && <p className="muted">{run.statusReason}</p>}
      <p className="muted small">Provider: {run.provider?.id ?? "?"} ({run.provider?.used ? "used" : "not used"}) · Isolation: {run.isolation?.level ?? "n/a"} ({run.isolation?.jail?.active ? "OS jail active: no network, no host PIDs, read-only filesystem outside the workspace" : "OS jail not active"}{run.isolation?.jail && !run.isolation.jail.active && run.isolation.jail.reason ? ` — ${run.isolation.jail.reason}` : ""}) · Phase: {run.phase ?? "?"}</p>
      {run.plan && <section><h4>Plan <small>({run.plan.source})</small></h4><ol className="dash-plan">{run.plan.steps.map((s) => <li key={s.id} className={`step ${s.status}`}><span aria-hidden>{STEP_GLYPH[s.status] ?? "·"}</span> <b>{s.role}</b> {s.title}{s.note ? <em> — {s.note}</em> : null}</li>)}</ol></section>}
      <section><h4>Tests</h4>
        <ul className="dash-tests">
          <li>Baseline (before edits): {run.baseline ? (run.baseline.noTests ? "no tests" : run.baseline.ok ? "pass" : `FAIL (${run.baseline.failTotal})`) : "—"}</li>
          {(run.attempts ?? []).map((a) => <li key={a.n}>Attempt {a.n} ({a.kind}, {a.source}): edited {a.applied.join(", ") || "nothing"} → <b className={a.suite?.ok ? "ok" : "bad"}>{a.suite ? (a.suite.ok ? "pass" : `FAIL${a.failureClass ? ` · ${a.failureClass}` : ""}`) : "not run"}</b>{a.rejected.length ? ` · rejected: ${a.rejected.map((r) => r.path).join(", ")}` : ""}</li>)}
          {run.regressions?.length ? <li className="bad">Regressions: {run.regressions.join("; ")}</li> : null}
        </ul>
      </section>
      <section><h4>Security review</h4>{run.findings?.length ? <ul className="dash-findings">{run.findings.map((f, i) => <li key={i} className={f.severity}><b>{f.severity}</b> {f.rule} — {f.file}{f.line ? `:${f.line}` : ""}: {f.message}</li>)}</ul> : <p className="muted small">{run.finishedAt || run.findings ? "No findings." : "Pending."}</p>}</section>
      {run.filesChanged?.length ? <section><h4>Changes</h4><pre className="dash-stat">{run.diffStat}</pre><div className="row"><button className="btn" onClick={async () => setDiff(await api.text(`/api/runs/${run.runId}/patch`))}>Show diff</button><span className={`badge ${tone(run.apply?.state ?? "")}`}>apply: {run.apply?.state ?? "n/a"}</span></div>{diff !== null && <DiffView text={diff} />}</section> : null}
      <section><h4>Agent activity</h4>
        <label className="small"><input type="checkbox" checked={showTools} onChange={(e) => setShowTools(e.target.checked)} /> show tool calls</label>
        <ul className="dash-events">{events.slice(-40).map((e) => <li key={e.seq} className={e.type}><span aria-hidden>{AGENT_GLYPH[e.agent] ?? "·"}</span> <b>{e.agent}</b> {e.message}</li>)}{!events.length && <li className="muted">No events yet.</li>}</ul>
      </section>
      <div className="row">
        <button className="btn" onClick={async () => setReport(await api.text(`/api/runs/${run.runId}/report`))}>Engineering report</button>
        <button className="btn" onClick={async () => { const r = await api.get<{ records: unknown[]; verification: { ok: boolean; count: number } }>(`/api/runs/${run.runId}/audit`); setAudit(r.verification); }}>Verify audit log</button>
        {audit && <span className={`badge ${audit.ok ? "ok" : "bad"}`}>audit chain {audit.ok ? "valid" : "BROKEN"} · {audit.count} records</span>}
      </div>
      {run.limitations?.length ? <ul className="muted small">{[...new Set(run.limitations)].map((l) => <li key={l}>{l}</li>)}</ul> : null}
      {report !== null && <pre className="dash-report">{report}</pre>}
    </div>
  );
}

export function DashboardPage() {
  const [url, setUrl] = useState(DEFAULT_URL); const [token, setToken] = useState(""); const [api, setApi] = useState<Api | null>(null);
  const [err, setErr] = useState<string | null>(null); const [notice, setNotice] = useState<string | null>(null);
  const [health, setHealth] = useState<Health | null>(null); const [git, setGit] = useState<GitStatus | null>(null); const [approvals, setApprovals] = useState<Approval[]>([]);
  const [runs, setRuns] = useState<RunRow[]>([]); const [memory, setMemory] = useState<MemoryInfo | null>(null); const [sel, setSel] = useState<string | null>(null); const [run, setRun] = useState<RunDetail | null>(null);
  const [request, setRequest] = useState(""); const [repairs, setRepairs] = useState(3); const [msg, setMsg] = useState(""); const [branch, setBranch] = useState(""); const [suggest, setSuggest] = useState<string[]>([]);
  const selRef = useRef<string | null>(null); selRef.current = sel;
  const feedbackRef = useRef<HTMLDivElement>(null);

  // scroll to + flash the feedback bar every time err or notice changes
  useEffect(() => {
    const el = feedbackRef.current;
    if (!el || (!err && !notice)) return;
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    el.classList.remove("feedback-flash");
    void el.offsetWidth; // force reflow so animation restarts
    el.classList.add("feedback-flash");
    const t = setTimeout(() => el.classList.remove("feedback-flash"), 3000);
    return () => clearTimeout(t);
  }, [err, notice]);

  const fail = useCallback((e: unknown) => { setErr(e instanceof ApiError ? `${e.message}${e.code && e.code !== "http_error" ? ` (${e.code})` : ""}` : e instanceof Error ? e.message : String(e)); if (e instanceof ApiError && (e.status === 401 || e.status === 429)) setApi(null); }, []);
  const refresh = useCallback(async (a: Api) => {
    try {
      const [h, g, ap, rs, m] = await Promise.all([a.get<Health>("/api/health"), a.get<GitStatus>("/api/git/status"), a.get<{ approvals: Approval[] }>("/api/approvals?status=pending"), a.get<{ runs: RunRow[] }>("/api/runs"), a.get<MemoryInfo>("/api/memory")]);
      setHealth(h); setGit(g); setApprovals(ap.approvals); setRuns(rs.runs); setMemory(m);
      if (selRef.current) setRun(await a.get<RunDetail>(`/api/runs/${encodeURIComponent(selRef.current)}`));
      setErr(null);
    } catch (e) { fail(e); }
  }, [fail]);
  useEffect(() => { if (!api) return; void refresh(api); const t = setInterval(() => void refresh(api), 1500); return () => clearInterval(t); }, [api, refresh]);
  useEffect(() => { if (api && sel) api.get<RunDetail>(`/api/runs/${encodeURIComponent(sel)}`).then(setRun).catch(fail); else setRun(null); }, [api, sel, fail]);

  const connect = (e: React.FormEvent): void => {
    e.preventDefault(); setErr(null);
    if (!isLoopbackUrl(url)) { setErr("Refusing to connect: only http://127.0.0.1 or http://localhost servers are allowed, so your token can never leave this machine."); return; }
    if (!token.trim()) { setErr("Paste the token printed by `aether serve`."); return; }
    setApi(createApi(url, token.trim()));
  };
  const disconnect = (): void => { setApi(null); setToken(""); setHealth(null); setGit(null); setApprovals([]); setRuns([]); setRun(null); setSel(null); setNotice(null); };
  const act = async (fn: (a: Api) => Promise<unknown>, ok?: (r: unknown) => string | null): Promise<void> => { if (!api) return; try { const r = await fn(api); setNotice(ok ? ok(r) : null); await refresh(api); } catch (e) { fail(e); } };
  const decide = (id: string, d: "approve" | "deny") => act((a) => a.post(`/api/approvals/${id}`, { decision: d }), (r) => { const x = r as { approval?: { status: string }; result?: { ok?: boolean; error?: { message?: string } | string }; error?: string }; return x.error ? `Not executed: ${x.error}` : `${x.approval?.status ?? d}${x.result && x.result.ok === false ? ` — but the operation failed: ${typeof x.result.error === "string" ? x.result.error : x.result.error?.message ?? ""}` : ""}`; });
  const gitReq = (path: string, body: unknown) => act((a) => a.post(path, body), (r) => { const x = r as { skipped?: { path: string }[]; staged?: string[]; status?: string; reason?: string; suggestions?: { message: string }[]; ok?: boolean; error?: string }; if (x.suggestions && x.status === "needs_message") setSuggest(x.suggestions.map((s) => s.message)); return x.status === "pending_approval" ? "Waiting for your approval below — nothing has happened yet." : x.status === "blocked" ? `Blocked: ${x.reason}` : x.ok === false ? `Refused: ${x.error}` : x.status === "needs_message" ? "Pick or type a message." : x.ok === true && x.skipped?.length ? `Staged ${x.staged?.length ?? 0} file(s). Kept out (secret-class): ${x.skipped.map((k) => k.path).join(", ")}` : "Done."; });
  const startRun = (): Promise<void> => act(async (a) => { const r = await a.post<{ runId: string }>("/api/runs", { request, max_repairs: repairs }); setSel(r.runId); return r; }, () => "Run started in an isolated worktree.");
  const files = useMemo(() => (git ? { s: git.staged.length, u: git.unstaged.length, t: git.untracked.length } : null), [git]);

  if (!api) return (
    <div className="page inner dash">
      <div className="wrap pagehead">
        <h1>Engineering dashboard</h1>
        <p className="lede">Not connected. This page runs nothing by itself: it displays what your local <code>aether serve</code> returns — plans, agent activity, test results, diffs, approvals and history. Nothing here is simulated.</p>
        <form className="dash-connect" onSubmit={connect}>
          <label>Server URL<input type="text" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} /></label>
          <label>Token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} placeholder="printed by `aether serve`" /></label>
          <button className="btn primary" type="submit">Connect</button>
        </form>
        {err && <p role="alert" className="dash-err">{err}</p>}
        <p className="muted small">Start it with <code>aether serve</code> (add <code>--allow-origin {typeof window !== "undefined" ? window.location.origin : "…"}</code> if you opened this page from another origin). The token lives in memory only and is sent only to a loopback address.</p>
      </div>
    </div>
  );

  return (
    <div className="page inner dash">
      <div className="wrap pagehead">
        <div className="row"><h1>Engineering dashboard</h1><span className="badge ok">live · {health?.workspace ?? "…"}</span><button className="btn ghost" onClick={disconnect}>Disconnect</button></div>
        <p className="muted small">Provider: {health?.provider.id ?? "…"} {health && !health.provider.available ? "(offline: deterministic analysis only — runs need a model or a supplied patch)" : ""} · {health?.isolation}</p>
        {(err || notice) && (
          <div ref={feedbackRef}>
            {err && <p role="alert" className="dash-err">{err}</p>}
            {notice && <p role="status" className="dash-notice">{notice}</p>}
          </div>
        )}

        <div className="dash-grid">
          <section className="dash-panel" aria-label="Git (OATH)">
            <h2>OATH · Git {git?.branch ? <span className="badge">{git.branch}</span> : null}</h2>
            {git && <>
              <p className="muted small">{git.upstream ? `tracking ${git.upstream} · ${git.ahead ?? 0} ahead, ${git.behind ?? 0} behind` : "no upstream"} · remotes: {git.remotes.map((r) => `${r.name} (${r.url})`).join(", ") || "none"}</p>
              {git.inProgress && <p className="dash-err">A {git.inProgress} is in progress.</p>}
              <ul className="dash-files" aria-label="Working tree">
                {git.conflicts.map((f) => <li key={"c" + f} className="bad">✖ conflict {f}</li>)}
                {git.staged.map((f) => <li key={"s" + f.path} className="ok">● staged {f.label} {f.path}</li>)}
                {git.unstaged.map((f) => <li key={"u" + f.path} className="warn">○ {f.label} {f.path}</li>)}
                {git.untracked.map((f) => <li key={"t" + f} className="muted">? {f}</li>)}
                {git.clean && <li className="muted">Working tree clean.</li>}
              </ul>
              <div className="row">
                <button className="btn" disabled={!files || (files.u + files.t === 0)} onClick={() => gitReq("/api/git/stage", { all: true })} title="Stages everything including .env and secret files — use 'Stage all except secrets' to be safe">Stage all ⚠</button>
                <button className="btn" disabled={!files || (files.u + files.t === 0)} onClick={() => gitReq("/api/git/stage", { all: true, skipSensitive: true })}>Stage all except secrets</button>
                <input type="text" aria-label="Branch name" placeholder="new-branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
                <button className="btn" disabled={!branch.trim()} onClick={() => gitReq("/api/git/branch", { name: branch.trim(), mode: "create-switch" })}>Create + switch</button>
              </div>
              <p className="muted small dash-stage-note">⚠ <b>Stage all</b> includes <code>.env</code> and other secret files. Prefer <b>Stage all except secrets</b> unless you intentionally want to stage them.</p>
              <div className="row">
                <input type="text" aria-label="Commit message" placeholder="feat(scope): what changed" value={msg} onChange={(e) => setMsg(e.target.value)} />
                <button className="btn" onClick={() => gitReq("/api/git/commit", { message: msg.trim() || undefined })}>{msg.trim() ? "Request commit" : "Suggest messages"}</button>
                <button className="btn" onClick={() => gitReq("/api/git/push", {})}>Request push</button>
              </div>
              {suggest.length ? <ul className="dash-suggest">{suggest.map((s) => <li key={s}><button className="chip" onClick={() => setMsg(s)}>{s}</button></li>)}</ul> : null}
              <p className="muted small">Secret-class files are never staged from here; commit and push only run after you approve them below.</p>
            </>}
          </section>

          <section className="dash-panel" aria-label="Approvals">
            <h2>Approvals <span className="badge warn">{approvals.length} pending</span></h2>
            {approvals.length ? <ul className="dash-approvals">{approvals.map((a) => <ApprovalCard key={a.id} a={a} onDecide={decide} />)}</ul> : <p className="muted small">Nothing is waiting for you.</p>}
          </section>

          <section className="dash-panel wide" aria-label="Autonomous runs">
            <h2>Autonomous runs</h2>
            <div className="row">
              <textarea aria-label="Engineering request" placeholder="Describe the problem, e.g. “The cart total ignores quantity”" value={request} onChange={(e) => setRequest(e.target.value)} />
              <label className="small">repairs <input type="number" min={0} max={5} value={repairs} onChange={(e) => setRepairs(Math.max(0, Math.min(5, Number(e.target.value) || 0)))} /></label>
              <button className="btn primary" disabled={request.trim().length < 3} onClick={() => void startRun()}>Start run</button>
            </div>
            <div className="dash-split">
              <ul className="dash-runs" aria-label="Run history">{runs.map((r) => <li key={r.runId}><button className={`runbtn ${sel === r.runId ? "sel" : ""}`} onClick={() => setSel(r.runId)}><span className={`badge ${tone(r.status)}`}>{r.status}</span> {r.request.slice(0, 70)}<small>{r.runId} · {r.phase}</small></button></li>)}{!runs.length && <li className="muted small">No runs yet.</li>}</ul>
              <div>{run && api ? <RunView run={run} api={api} /> : <p className="muted small">Select a run to see its plan, agent activity, tests, diff and audit trail.</p>}</div>
            </div>
            {memory && <p className="muted small">Memory: {memory.verifiedNotes} verified note(s), {memory.unverifiedNotes} unverified (never shown to a model). {memory.strategies.map((s) => `${s.name} ${s.successes}/${s.attempts}`).join(" · ")}</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
