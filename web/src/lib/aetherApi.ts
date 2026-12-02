// Client for `aether serve`. The dashboard shows ONLY what this server returns: there is no mock data path.
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
/** The bearer key must never be sent to a non-local host: only loopback servers are accepted. */
export function isLoopbackUrl(raw: string): boolean {
  try { const u = new URL(raw); return u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname); } catch { return false; }
}
export interface Api { get<T = unknown>(path: string): Promise<T>; post<T = unknown>(path: string, body: unknown): Promise<T>; text(path: string): Promise<string> }

export function createApi(base: string, bearerKey: string, f: typeof fetch = (...a) => fetch(...a)): Api {
  if (!isLoopbackUrl(base)) throw new ApiError(0, "not_loopback", "Only http://127.0.0.1 or http://localhost servers are allowed.");
  const root = new URL(base).origin;
  async function req(method: string, path: string, body?: unknown): Promise<string> {
    const res = await f(root + path, { method, headers: { authorization: `Bearer ${bearerKey}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) { let j: { error?: { code?: string; message?: string } } = {}; try { j = JSON.parse(text); } catch { /* not json */ } throw new ApiError(res.status, j.error?.code ?? "http_error", j.error?.message ?? `HTTP ${res.status}`); }
    return text;
  }
  return {
    get: async <T,>(p: string) => JSON.parse(await req("GET", p)) as T,
    post: async <T,>(p: string, b: unknown) => JSON.parse(await req("POST", p, b)) as T,
    text: (p: string) => req("GET", p),
  };
}

// ── shapes returned by the server (a subset: what the UI renders) ──
export interface Health { ok: boolean; version: string; workspace: string; provider: { id: string; available: boolean }; isolation: string; osJail?: { available: boolean; reason?: string; loopback: boolean } }
export interface FileEntry { path: string; label: string; origPath?: string }
export interface GitStatus { branch: string | null; detached: boolean; upstream: string | null; ahead: number | null; behind: number | null; remotes: { name: string; url: string }[]; staged: FileEntry[]; unstaged: FileEntry[]; untracked: string[]; conflicts: string[]; clean: boolean; inProgress: string | null }
export interface Approval { id: string; kind: string; summary: string; risk: "low" | "medium" | "high"; reasons: string[]; preview: string; ts: string; status: string }
export interface RunRow { runId: string; request: string; status: string; at: string; phase: string }
export interface PlanStep { id: string; title: string; role: string; status: string; note?: string }
export interface SuiteSummary { ok: boolean; noTests: boolean; passTotal: number; failTotal: number; commands: { command: string; code: number | null; timedOut: boolean; skipped?: string; class: string | null }[] }
export interface Attempt { n: number; kind: string; source: string; applied: string[]; rejected: { path: string; reason: string }[]; suite: SuiteSummary | null; failureClass: string | null }
export interface Finding { severity: "high" | "medium" | "low"; rule: string; file: string; line?: number; message: string }
export interface RunEvent { seq: number; ts: string; agent: string; type: string; message: string }
export interface RunDetail {
  runId: string; request: string; status: string; statusReason?: string; phase?: string; finishedAt?: string;
  plan?: { source: string; steps: PlanStep[] } | null; baseline?: SuiteSummary | null; final?: SuiteSummary | null; attempts?: Attempt[]; regressions?: string[]; findings?: Finding[];
  filesChanged?: { path: string; status: string }[]; diffStat?: string; apply?: { state: string; detail?: string }; isolation?: { level: string; osBoundary: boolean; jail?: { active: boolean; mode: string; reason?: string; loopback?: boolean } } | null;
  provider?: { id: string; used: boolean }; audit?: { records: number; chainValid: boolean }; events?: RunEvent[]; limitations?: string[];
}
export interface MemoryInfo { strategies: { name: string; attempts: number; successes: number }[]; verifiedNotes: number; unverifiedNotes: number }
