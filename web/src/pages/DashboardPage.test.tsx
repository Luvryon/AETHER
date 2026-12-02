import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../App";
import { createApi, isLoopbackUrl, ApiError } from "../lib/aetherApi";

const TEST_AUTH = "t0k3n-abc123";
const health = { ok: true, version: "4.0.0", workspace: "myrepo", provider: { id: "none", available: false }, isolation: "workspace (git worktree + confined filesystem + command allowlist); NOT an OS-level sandbox" };
const gitStatus = { branch: "main", detached: false, upstream: "origin/main", ahead: 1, behind: 0, remotes: [{ name: "origin", url: "https://example.com/o/r.git" }], staged: [{ path: "src/a.ts", label: "modified" }], unstaged: [{ path: "b.ts", label: "modified" }], untracked: ["new.ts"], conflicts: [], clean: false, inProgress: null };
const runDetail = {
  runId: "run-abc-1", request: "The cart total ignores quantity", status: "verified", statusReason: "tests and builds pass", phase: "approval", finishedAt: undefined,
  plan: { source: "deterministic", steps: [{ id: "s1", title: "Investigate", role: "investigator", status: "done" }, { id: "s3", title: "Implement the change", role: "implementer", status: "done" }] },
  baseline: { ok: false, noTests: false, passTotal: 1, failTotal: 1, commands: [] }, final: { ok: true, noTests: false, passTotal: 2, failTotal: 0, commands: [] },
  attempts: [{ n: 0, kind: "initial", source: "provider", applied: ["src/cart.js"], rejected: [], suite: { ok: false, noTests: false, passTotal: 1, failTotal: 1, commands: [] }, failureClass: "assertion" }, { n: 1, kind: "repair", source: "provider", applied: ["src/cart.js"], rejected: [], suite: { ok: true, noTests: false, passTotal: 2, failTotal: 0, commands: [] }, failureClass: null }],
  regressions: [], findings: [{ severity: "medium", rule: "dynamic-code", file: "src/x.js", line: 3, message: "dynamic code or process execution added" }], filesChanged: [{ path: "src/cart.js", status: "M" }], diffStat: " src/cart.js | 2 +-",
  apply: { state: "pending" }, isolation: { level: "workspace", osBoundary: false, jail: { mode: "auto", active: false, reason: "OS jail needs Linux (this is darwin)." } }, provider: { id: "scripted", used: true }, events: [{ seq: 1, ts: "", agent: "investigator", type: "result", message: "total() ignores the quantity" }, { seq: 2, ts: "", agent: "tester", type: "tool", message: "run_tests" }],
};
interface Call { method: string; url: string; auth?: string; body?: unknown }
function server(over: Record<string, (c: Call) => unknown> = {}) {
  const calls: Call[] = [];
  const routes: Record<string, (c: Call) => unknown> = {
    "GET /api/health": () => health, "GET /api/git/status": () => gitStatus, "GET /api/runs": () => ({ runs: [{ runId: "run-abc-1", request: "The cart total ignores quantity", status: "verified", at: "", phase: "approval" }] }),
    "GET /api/memory": () => ({ strategies: [{ name: "implement:ai-patch", attempts: 2, successes: 1 }], verifiedNotes: 1, unverifiedNotes: 2 }),
    "GET /api/approvals?status=pending": () => ({ approvals: [{ id: "ap1", kind: "git.push", summary: "push main to origin", risk: "high", reasons: ["publishes commits"], preview: "git push origin main", ts: "", status: "pending" }, { id: "ap2", kind: "apply.patch", summary: "apply 1 file(s)", risk: "low", reasons: [], preview: "src/cart.js | 2 +-", ts: "", status: "pending" }] }),
    "GET /api/runs/run-abc-1": () => runDetail, "GET /api/runs/run-abc-1/patch": () => "@@ -1 +1 @@\n-old line\n+new line\n",
    ...over,
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url); const key = `${init?.method ?? "GET"} ${u.pathname}${u.search}`;
    const call: Call = { method: init?.method ?? "GET", url: key, auth: (init?.headers as Record<string, string>)?.authorization, body: init?.body ? JSON.parse(init.body as string) : undefined };
    calls.push(call);
    const h = routes[key] ?? routes[`${call.method} ${u.pathname}`];
    if (!h) return new Response(JSON.stringify({ error: { code: "not_found", message: "no route " + key } }), { status: 404 });
    try { const out = h(call); return typeof out === "string" ? new Response(out) : new Response(JSON.stringify(out)); } catch (e) { const x = e as { status: number; code: string; message: string }; return new Response(JSON.stringify({ error: { code: x.code, message: x.message } }), { status: x.status }); }
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}
const mount = () => render(<MemoryRouter initialEntries={["/dashboard"]}><App /></MemoryRouter>);
const connect = () => { fireEvent.change(screen.getByLabelText(/TEST_AUTH/), { target: { value: TEST_AUTH } }); fireEvent.click(screen.getByRole("button", { name: "Connect" })); };

beforeEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); window.scrollTo = () => {}; Element.prototype.scrollIntoView = () => {}; });

describe("aetherApi", () => {
  it("only accepts loopback servers, so the TEST_AUTH can never be sent elsewhere", () => {
    for (const ok of ["http://127.0.0.1:7777", "http://localhost:7777"]) expect(isLoopbackUrl(ok)).toBe(true);
    for (const bad of ["https://evil.example", "http://evil.example:7777", "http://127.0.0.1.evil.example", "http://192.168.1.5:7777", "javascript:alert(1)", "not a url", "ftp://127.0.0.1"]) expect(isLoopbackUrl(bad)).toBe(false);
    expect(() => createApi("https://evil.example", "t")).toThrow(ApiError);
  });
  it("sends the bearer key and surfaces server error messages", async () => {
    const { calls } = server({ "GET /api/health": () => { throw { status: 401, code: "unauthorized", message: "Missing or invalid bearer token." }; } });
    const api = createApi("http://127.0.0.1:7777", TEST_AUTH);
    await expect(api.get("/api/health")).rejects.toMatchObject({ status: 401, code: "unauthorized", message: "Missing or invalid bearer token." });
    expect(calls[0].auth).toBe(`Bearer ${TEST_AUTH}`);
  });
});

describe("demo honesty", () => {
  it("the terminal page says it is a demo and points to the real dashboard", () => {
    render(<MemoryRouter initialEntries={["/terminal"]}><App /></MemoryRouter>);
    const n = screen.getByTestId("demo-note"); expect(n.textContent).toMatch(/demo over a built-in sample project/); expect(n.textContent).toMatch(/no real repository, Git remote or test run is involved/);
    expect(n.querySelector("a")?.getAttribute("href")).toBe("/dashboard");
  });
});

describe("DashboardPage", () => {
  it("is honest when not connected: no data, no simulation, no network call", () => {
    const { fetchMock } = server(); mount();
    expect(screen.getByText(/Not connected/)).toBeTruthy(); expect(screen.getByText(/Nothing here is simulated/)).toBeTruthy();
    expect(screen.queryByText(/myrepo/)).toBeNull(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("refuses a non-loopback server URL without sending anything", () => {
    const { fetchMock } = server(); mount();
    fireEvent.change(screen.getByLabelText(/Server URL/), { target: { value: "https://evil.example" } }); connect();
    expect(screen.getByRole("alert").textContent).toMatch(/Refusing to connect/); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("requires a TEST_AUTH", () => { const { fetchMock } = server(); mount(); fireEvent.click(screen.getByRole("button", { name: "Connect" })); expect(screen.getByRole("alert").textContent).toMatch(/Paste the TEST_AUTH/); expect(fetchMock).not.toHaveBeenCalled(); });
  it("connects, shows only server data, and never persists the TEST_AUTH", async () => {
    const { calls } = server(); mount(); connect();
    expect(await screen.findByText(/live · myrepo/)).toBeTruthy();
    expect(screen.getByText(/NOT an OS-level sandbox/)).toBeTruthy(); expect(screen.getByText(/offline: deterministic analysis only/)).toBeTruthy();
    expect(screen.getByText(/tracking origin\/main · 1 ahead, 0 behind/)).toBeTruthy(); expect(screen.getByText(/staged modified src\/a.ts/)).toBeTruthy(); expect(screen.getByText(/\? new.ts/)).toBeTruthy();
    expect(screen.getByText(/1 verified note\(s\), 2 unverified \(never shown to a model\)/)).toBeTruthy();
    expect(calls.every((c) => c.auth === `Bearer ${TEST_AUTH}`)).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain(TEST_AUTH); expect(JSON.stringify({ ...sessionStorage })).not.toContain(TEST_AUTH);
  });
  it("shows approvals with exact previews; a HIGH-risk approval needs a second, explicit confirmation", async () => {
    const { calls } = server({ "POST /api/approvals/ap1": () => ({ approval: { status: "approved" }, result: { ok: true } }), "POST /api/approvals/ap2": () => ({ approval: { status: "denied" } }) });
    mount(); connect(); await screen.findByText("push main to origin");
    expect(screen.getByText("git push origin main")).toBeTruthy(); expect(screen.getByText(/high risk/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve…" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: /Yes, push now/ }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ decision: "approve" }));
    expect(calls.find((c) => c.method === "POST")?.url).toBe("POST /api/approvals/ap1");
    fireEvent.click(screen.getAllByRole("button", { name: "Deny" })[1]);
    await waitFor(() => expect(calls.filter((c) => c.method === "POST").pop()?.body).toEqual({ decision: "deny" }));
  });
  it("reports a failed operation honestly instead of claiming success", async () => {
    server({ "POST /api/approvals/ap2": () => ({ approval: { status: "approved" }, result: { ok: false, error: { message: "non-fast-forward" } } }) });
    mount(); connect(); await screen.findByText("apply 1 file(s)"); fireEvent.click(screen.getAllByRole("button", { name: "Approve" })[0]);
    expect((await screen.findByRole("status")).textContent).toMatch(/operation failed: non-fast-forward/);
  });
  it("'Stage all except secrets' asks for it explicitly and tells the person which files were deliberately left out", async () => {
    const { calls } = server({ "POST /api/git/stage": () => ({ ok: true, staged: ["src/a.ts", "notes.txt"], skipped: [{ path: ".env", why: "environment file" }] }) });
    mount(); connect(); await screen.findByText(/live · myrepo/);
    fireEvent.click(screen.getByRole("button", { name: "Stage all except secrets" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/Staged 2 file\(s\)\. Kept out \(secret-class\): \.env/);
    const c = calls.find((x) => x.url.endsWith("/api/git/stage")); expect(c?.body).toEqual({ all: true, skipSensitive: true });
  });
  it("git actions go through the API and say that nothing happened until approved", async () => {
    const { calls } = server({ "POST /api/git/commit": () => ({ status: "pending_approval", approvalId: "ap9" }), "POST /api/git/stage": () => ({ ok: false, error: "Refusing to stage secret-class files: .env" }) });
    mount(); connect(); await screen.findByText(/live · myrepo/);
    fireEvent.click(screen.getByRole("button", { name: "Stage all" })); expect((await screen.findByRole("status")).textContent).toMatch(/Refused: Refusing to stage secret-class files/);
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "feat(x): add y" } }); fireEvent.click(screen.getByRole("button", { name: "Request commit" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Waiting for your approval below — nothing has happened yet/));
    expect(calls.find((c) => c.url === "POST /api/git/commit")?.body).toEqual({ message: "feat(x): add y" });
  });
  it("starts a run and displays the real plan, agent activity, attempts, findings and diff from the server", async () => {
    const { calls } = server({ "POST /api/runs": () => ({ runId: "run-abc-1" }) }); mount(); connect(); await screen.findByText(/live · myrepo/);
    fireEvent.change(screen.getByLabelText("Engineering request"), { target: { value: "The cart total ignores quantity" } }); fireEvent.click(screen.getByRole("button", { name: "Start run" }));
    await waitFor(() => expect(calls.find((c) => c.url === "POST /api/runs")?.body).toEqual({ request: "The cart total ignores quantity", max_repairs: 3 }));
    expect(await screen.findByText(/Implement the change/)).toBeTruthy();
    expect(screen.getByText(/Baseline \(before edits\): FAIL \(1\)/)).toBeTruthy(); expect(screen.getByText(/Attempt 0 \(initial, provider\)/)).toBeTruthy(); expect(screen.getByText(/FAIL · assertion/)).toBeTruthy();
    expect(screen.getByText(/dynamic code or process execution added/)).toBeTruthy(); expect(screen.getByText(/total\(\) ignores the quantity/)).toBeTruthy();
    expect(screen.queryByText("run_tests")).toBeNull(); fireEvent.click(screen.getByLabelText(/show tool calls/)); expect(screen.getByText("run_tests")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show diff" })); const diff = await screen.findByLabelText("Patch"); expect(diff.querySelector(".add")?.textContent).toMatch(/new line/); expect(diff.querySelector(".del")?.textContent).toMatch(/old line/);
    expect(screen.getByText(/OS jail not active — OS jail needs Linux/)).toBeTruthy(); expect(screen.queryByText(/OS jail active/)).toBeNull(); expect(screen.getByText(/apply: pending/)).toBeTruthy();
  });
  it("shows the OS jail as active only when the run's report says so (and never otherwise)", async () => {
    const jailed = { ...runDetail, isolation: { level: "workspace+os-jail", osBoundary: true, jail: { mode: "auto", active: true, loopback: true } } };
    server({ "POST /api/runs": () => ({ runId: "run-abc-1" }), "GET /api/runs/run-abc-1": () => jailed }); mount(); connect(); await screen.findByText(/live · myrepo/);
    fireEvent.change(screen.getByLabelText("Engineering request"), { target: { value: "fix the cart total" } }); fireEvent.click(screen.getByRole("button", { name: "Start run" }));
    expect(await screen.findByText(/OS jail active: no network, no host PIDs, read-only filesystem outside the workspace/)).toBeTruthy(); expect(screen.queryByText(/OS jail not active/)).toBeNull();
  });
  it("a 401 drops the connection and shows the server's reason; Disconnect clears everything", async () => {
    server({ "GET /api/health": () => { throw { status: 401, code: "unauthorized", message: "Missing or invalid bearer TEST_AUTH." }; } });
    mount(); connect(); expect((await screen.findByRole("alert")).textContent).toMatch(/Missing or invalid bearer TEST_AUTH/); expect(screen.getByText(/Not connected/)).toBeTruthy();
  });
  it("Disconnect returns to the not-connected state", async () => {
    server(); mount(); connect(); await screen.findByText(/live · myrepo/); fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByText(/Not connected/)).toBeTruthy(); expect((screen.getByLabelText(/TEST_AUTH/) as HTMLInputElement).value).toBe("");
  });
});
