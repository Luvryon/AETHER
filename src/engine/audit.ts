import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { redactSecrets } from "../core/redact";

export interface AuditRecord { seq: number; ts: string; runId: string; kind: string; data: unknown; prev: string; hash: string }
const GENESIS = "0".repeat(64);

export function redactDeep(v: unknown): unknown {
  if (typeof v === "string") return redactSecrets(v);
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redactDeep(x)]));
  return v;
}
const digest = (prev: string, seq: number, ts: string, runId: string, kind: string, data: string) =>
  crypto.createHash("sha256").update([prev, seq, ts, runId, kind, data].join("\n")).digest("hex");

/** Append-only JSONL with a hash chain: truncation or edits are detectable. It is evidence, not a security boundary. */
export class AuditLog {
  private seq = 0;
  private prev = GENESIS;
  constructor(readonly file: string, readonly runId: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const last = AuditLog.read(file).pop();
    if (last) { this.seq = last.seq; this.prev = last.hash; }
  }
  append(kind: string, data: unknown): AuditRecord {
    const ts = new Date().toISOString();
    const clean = redactDeep(data);
    const seq = ++this.seq;
    const hash = digest(this.prev, seq, ts, this.runId, kind, JSON.stringify(clean));
    const rec: AuditRecord = { seq, ts, runId: this.runId, kind, data: clean, prev: this.prev, hash };
    fs.appendFileSync(this.file, JSON.stringify(rec) + "\n", { mode: 0o600 });
    this.prev = hash;
    return rec;
  }
  get head(): string { return this.prev; }
  static read(file: string): AuditRecord[] {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf-8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as AuditRecord]; } catch { return []; } });
  }
  static verify(file: string): { ok: boolean; count: number; badAt?: number } {
    const recs = AuditLog.read(file);
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf-8").split("\n").filter(Boolean).length : 0;
    if (recs.length !== lines) return { ok: false, count: recs.length, badAt: recs.length + 1 };
    let prev = GENESIS;
    for (const r of recs) {
      if (r.prev !== prev || r.hash !== digest(prev, r.seq, r.ts, r.runId, r.kind, JSON.stringify(r.data))) return { ok: false, count: recs.length, badAt: r.seq };
      prev = r.hash;
    }
    return { ok: true, count: recs.length };
  }
}
