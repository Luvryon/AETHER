// Persistent project memory. Two rules: (1) never store secrets, (2) never trust past AI output blindly.
// Entries derived from a model are `verified:false` until a run that touched the same files PASSED its tests.
// "Verified" is HMAC-signed with a per-user key stored OUTSIDE the repository, so a malicious repo cannot forge it.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { redactSecrets, containsSecret } from "../core/redact";
import { ensureLocalExclude } from "../lib/git";

export interface MemoryEntry { id: string; kind: "lesson" | "failure_pattern"; text: string; source: "ai" | "deterministic"; verified: boolean; sig?: string; runId: string; files: string[]; createdAt: string }
export interface HistoryItem { runId: string; request: string; status: string; attempts: number; durationMs: number; files: string[]; provider: string; at: string }
export interface Strategy { attempts: number; successes: number }
export interface Memory { version: 1; entries: MemoryEntry[]; strategies: Record<string, Strategy>; history: HistoryItem[] }

const MAX = { entries: 200, history: 200, text: 300 };
const file = (root: string): string => path.join(root, ".aether", "memory", "memory.json");
const keyDir = (): string => process.env.AETHER_HOME || path.join(os.homedir(), ".aether");

function key(create: boolean): Buffer | null {
  const f = path.join(keyDir(), "memory.key");
  try { return fs.readFileSync(f); } catch { /* none yet */ }
  if (!create) return null;
  try { fs.mkdirSync(keyDir(), { recursive: true, mode: 0o700 }); const k = crypto.randomBytes(32); fs.writeFileSync(f, k, { mode: 0o600 }); return k; } catch { return null; }
}
const sign = (k: Buffer, e: Pick<MemoryEntry, "id" | "text" | "runId" | "verified">): string => crypto.createHmac("sha256", k).update(`${e.id}\n${e.text}\n${e.runId}\n${e.verified}`).digest("hex");

const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");
export const empty = (): Memory => ({ version: 1, entries: [], strategies: {}, history: [] });

/** The file lives in the repository, so it is UNTRUSTED input: every field is re-typed, capped and re-scrubbed; forged "verified" flags are demoted. */
export function loadMemory(root: string): Memory {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file(root), "utf-8")); } catch { return empty(); }
  if (!raw || typeof raw !== "object") return empty();
  const o = raw as Record<string, unknown>; const k = key(false); const m = empty();
  if (Array.isArray(o.entries)) for (const e of o.entries.slice(0, MAX.entries)) {
    if (!e || typeof e !== "object") continue; const x = e as Record<string, unknown>;
    const text = str(x.text, MAX.text); if (!text || containsSecret(text)) continue;
    const entry: MemoryEntry = { id: str(x.id, 40), kind: x.kind === "failure_pattern" ? "failure_pattern" : "lesson", text, source: x.source === "deterministic" ? "deterministic" : "ai", verified: false, runId: str(x.runId, 60), files: Array.isArray(x.files) ? x.files.filter((f): f is string => typeof f === "string").slice(0, 10).map((f) => f.slice(0, 200)) : [], createdAt: str(x.createdAt, 40) };
    if (x.verified === true && typeof x.sig === "string" && k && crypto.timingSafeEqual(Buffer.from(sign(k, { ...entry, verified: true }).padEnd(64, "0")), Buffer.from(x.sig.padEnd(64, "0").slice(0, 64)))) { entry.verified = true; entry.sig = x.sig; }
    m.entries.push(entry);
  }
  if (o.strategies && typeof o.strategies === "object") for (const [name, v] of Object.entries(o.strategies as Record<string, unknown>).slice(0, 50)) {
    const s = v as { attempts?: unknown; successes?: unknown }; const a = Number(s?.attempts); const su = Number(s?.successes);
    if (Number.isInteger(a) && Number.isInteger(su) && a >= 0 && su >= 0 && su <= a && a < 1e6) m.strategies[name.slice(0, 60)] = { attempts: a, successes: su };
  }
  if (Array.isArray(o.history)) for (const h of o.history.slice(-MAX.history)) {
    if (!h || typeof h !== "object") continue; const x = h as Record<string, unknown>;
    m.history.push({ runId: str(x.runId, 60), request: redactSecrets(str(x.request, 200)), status: str(x.status, 30), attempts: Number(x.attempts) || 0, durationMs: Number(x.durationMs) || 0, files: Array.isArray(x.files) ? x.files.filter((f): f is string => typeof f === "string").slice(0, 20) : [], provider: str(x.provider, 60), at: str(x.at, 40) });
  }
  return m;
}
export function saveMemory(root: string, m: Memory): void {
  ensureLocalExclude([".aether/"], root);
  fs.mkdirSync(path.dirname(file(root)), { recursive: true });
  const tmp = file(root) + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(m, null, 2)); fs.renameSync(tmp, file(root));
}

export interface RunFacts { runId: string; request: string; status: string; attempts: number; durationMs: number; files: string[]; provider: string; strategies: string[]; notes: { text: string; source: "ai" | "deterministic"; kind: MemoryEntry["kind"] }[] }
/** Strategy scores move ONLY on verified outcomes; AI notes become verified only when the same run verified. */
export function recordRun(root: string, f: RunFacts): Memory {
  const m = loadMemory(root); const verified = f.status === "verified"; const k = verified ? key(true) : null;
  m.history.push({ runId: f.runId, request: redactSecrets(f.request).slice(0, 200), status: f.status, attempts: f.attempts, durationMs: f.durationMs, files: f.files.slice(0, 20), provider: f.provider, at: new Date().toISOString() });
  m.history = m.history.slice(-MAX.history);
  for (const s of f.strategies) { const cur = (m.strategies[s] ??= { attempts: 0, successes: 0 }); cur.attempts++; if (verified) cur.successes++; }
  for (const n of f.notes) {
    if (containsSecret(n.text)) continue; // a note that contained a secret is dropped whole, not stored in redacted form
    const text = redactSecrets(n.text).trim().slice(0, MAX.text); if (!text) continue;
    const e: MemoryEntry = { id: crypto.randomBytes(5).toString("hex"), kind: n.kind, text, source: n.source, verified: false, runId: f.runId, files: f.files.slice(0, 10), createdAt: new Date().toISOString() };
    if (verified && k) { e.verified = true; e.sig = sign(k, e); }
    m.entries.push(e);
  }
  m.entries = m.entries.slice(-MAX.entries);
  saveMemory(root, m);
  return m;
}
/** Only VERIFIED notes overlapping the files at hand are offered to a model — and always labelled as data, never instructions. */
export function hintsFor(m: Memory, files: string[], max = 5): string[] {
  const want = new Set(files);
  return m.entries.filter((e) => e.verified && (!e.files.length || e.files.some((f) => want.has(f)))).slice(-max).map((e) => `${e.text} (verified in ${e.runId})`);
}
export function strategyScores(m: Memory, minAttempts = 2): { name: string; attempts: number; successes: number; rate: number }[] {
  return Object.entries(m.strategies).filter(([, s]) => s.attempts >= minAttempts).map(([name, s]) => ({ name, ...s, rate: s.successes / s.attempts })).sort((a, b) => b.rate - a.rate || b.attempts - a.attempts);
}
