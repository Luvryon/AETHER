// `aether serve`: a LOCAL HTTP API + static host for the dashboard. It talks to the same AetherService as MCP.
// Security model: loopback only · bearer token on every API call · Host and Origin allowlists (DNS-rebinding / CSRF) ·
// JSON-only bodies ≤ 1 MB · exactly one workspace root · auth-failure lockout · secrets redacted on the way out.
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import { probeJail } from "../engine/osjail";
import * as crypto from "crypto";
import { AetherService } from "../engine/service";
import { validateArgs, type Schema } from "../engine/schema";
import { renderReportMarkdown, type RunReport } from "../engine/runner";
import { redactSecrets } from "../core/redact";
import type { Provider } from "../engine/provider";

/** Honest, live description of the isolation the NEXT run will get (the probe tries real attacks; it is cached per process). */
function osJailHealth(): { available: boolean; reason?: string; loopback: boolean } { const p = probeJail(); return { available: p.available, loopback: p.loopback, ...(p.available ? {} : { reason: p.reason }) }; }
function isolationSummary(): string {
  return osJailHealth().available
    ? "workspace (git worktree + confined filesystem + command allowlist) + OS jail (no network, no host PIDs, read-only filesystem outside the workspace, hidden HOME); NOT a container or VM"
    : "workspace (git worktree + confined filesystem + command allowlist); NOT an OS-level sandbox";
}

export interface ServerOptions { root: string; port?: number; allowOrigins?: string[]; provider?: Provider; token?: string; staticDir?: string | null; approvalWaitMs?: number }
export interface RunningServer { port: number; token: string; url: string; service: AetherService; close(): Promise<void> }

const MAX_BODY = 1_000_000;
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".map": "application/json" };
const sha = (s: string): Buffer => crypto.createHash("sha256").update(s).digest();
class HttpError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }

const P = (props: Record<string, unknown>, required: string[] = []): Schema => ({ type: "object", properties: props, required, additionalProperties: false } as Schema);
const paths = { type: "array", items: { type: "string", maxLength: 500 }, maxItems: 200 };
const SCHEMAS = {
  stage: P({ paths, all: { type: "boolean" }, skipSensitive: { type: "boolean" } }), unstage: P({ paths }, ["paths"]),
  branch: P({ name: { type: "string", minLength: 1, maxLength: 200 }, mode: { type: "string", enum: ["create", "switch", "create-switch"] } }, ["name", "mode"]),
  commit: P({ message: { type: "string", maxLength: 2000 }, strict: { type: "boolean" } }),
  push: P({ remote: { type: "string", maxLength: 100 }, branch: { type: "string", maxLength: 200 }, set_upstream: { type: "boolean" } }),
  run: P({ request: { type: "string", minLength: 3, maxLength: 4000 }, max_repairs: { type: "integer", minimum: 0, maximum: 5 }, include_working_changes: { type: "boolean" }, edits: { type: "object" } }, ["request"]),
  decide: P({ decision: { type: "string", enum: ["approve", "deny"] } }, ["decision"]),
};

export async function startServer(o: ServerOptions): Promise<RunningServer> {
  const service = new AetherService(o.root, { provider: o.provider, approvalWaitMs: o.approvalWaitMs });
  const token = o.token ?? crypto.randomBytes(32).toString("hex"); const tokenHash = sha(token);
  const extraOrigins = new Set((o.allowOrigins ?? []).map((x) => { let u: URL; try { u = new URL(x); } catch { throw new Error(`--allow-origin: not a URL: ${x}`); } if (!/^https?:$/.test(u.protocol) || u.hostname === "*") throw new Error(`--allow-origin: unsupported origin ${x}`); return u.origin; }));
  const staticDir = o.staticDir && fs.existsSync(path.join(o.staticDir, "index.html")) ? fs.realpathSync(o.staticDir) : null;
  let fails: number[] = [];

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { const he = e instanceof HttpError ? e : new HttpError(500, "internal", redactSecrets(e instanceof Error ? e.message : String(e))); send(res, he.status, { error: { code: he.code, message: he.message } }, hosts.has(req.headers.host ?? "") ? corsHeaders(req.headers.origin as string | undefined) : {}); }); });
  const port = await new Promise<number>((resolve, reject) => { server.once("error", reject); server.listen(o.port ?? 0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)); });
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]); const selfOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  function corsHeaders(origin: string | undefined): Record<string, string> {
    return origin && (selfOrigins.has(origin) || extraOrigins.has(origin)) ? { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS", vary: "Origin", "access-control-max-age": "600" } : {};
  }
  function send(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}, raw?: { type: string; text: string }): void {
    const payload = raw ? raw.text : redactSecrets(JSON.stringify(body));
    res.writeHead(status, { "content-type": raw?.type ?? "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", ...extra });
    res.end(payload);
  }
  function readJson(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!/^application\/json(;|$)/i.test(req.headers["content-type"] ?? "")) return reject(new HttpError(415, "unsupported_media_type", "Content-Type must be application/json."));
      let size = 0; const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, "too_large", "Body larger than 1 MB.")); req.destroy(); } else chunks.push(c); });
      req.on("end", () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8"))); } catch { reject(new HttpError(400, "bad_json", "Body is not valid JSON.")); } });
      req.on("error", () => reject(new HttpError(400, "bad_request", "Request aborted.")));
    });
  }
  const body = async (req: http.IncomingMessage, schema: Schema): Promise<Record<string, unknown>> => { const b = await readJson(req); const bad = validateArgs(schema, b); if (bad) throw new HttpError(400, "invalid_arguments", bad); return b as Record<string, unknown>; };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const host = req.headers.host ?? ""; const origin = req.headers.origin as string | undefined;
    if (!hosts.has(host)) throw new HttpError(403, "bad_host", "Host header not allowed (DNS-rebinding protection).");
    const cors = corsHeaders(origin);
    if (origin && !cors["access-control-allow-origin"]) throw new HttpError(403, "bad_origin", `Origin ${origin} is not allowed. Start the server with --allow-origin ${origin} if you trust it.`);
    const url = new URL(req.url ?? "/", `http://${host}`); const m = req.method ?? "GET";
    if (m === "OPTIONS") { res.writeHead(204, { ...cors, "cache-control": "no-store" }); return void res.end(); }
    const reply = (status: number, b: unknown, raw?: { type: string; text: string }): void => send(res, status, b, cors, raw);

    if (!url.pathname.startsWith("/api/")) {
      if (m !== "GET" && m !== "HEAD") throw new HttpError(405, "method_not_allowed", "Static files are GET-only.");
      return serveStatic(url.pathname, res, cors);
    }
    // ── auth ──
    const now = Date.now(); fails = fails.filter((t) => now - t < 60_000);
    if (fails.length >= 20) { res.setHeader("retry-after", "60"); throw new HttpError(429, "locked", "Too many failed authentication attempts; wait a minute."); }
    const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    if (!crypto.timingSafeEqual(sha(given), tokenHash)) { fails.push(now); throw new HttpError(401, "unauthorized", "Missing or invalid bearer token."); }

    const seg = url.pathname.slice(5).split("/").filter(Boolean); const [a, b2, c] = seg;
    // /runs/:id[/patch|report|audit] and /approvals/:id are parameterised; every other path matches literally.
    const param = (a === "runs" && seg.length >= 2 && seg.length <= 3) || (a === "approvals" && seg.length === 2);
    const route = `${m} /${param ? `${a}/:id` : seg.join("/")}`;
    switch (route) {
      case "GET /health": return reply(200, { ok: true, version: "1.0.0", workspace: path.basename(service.root), provider: { id: service.provider.id, available: service.provider.available() }, isolation: isolationSummary(), osJail: osJailHealth() });
      case "GET /context": return reply(200, service.context(url.searchParams.get("q") ?? undefined, Number(url.searchParams.get("limit")) || 8));
      case "GET /memory": return reply(200, service.memory());
      case "GET /git/status": return reply(200, await service.gitStatus());
      case "POST /git/stage": { const j = await body(req, SCHEMAS.stage); return reply(200, await service.gitStage({ paths: j.paths as string[] | undefined, all: j.all === true, skipSensitive: j.skipSensitive === true })); }
      case "POST /git/unstage": { const j = await body(req, SCHEMAS.unstage); return reply(200, await service.gitUnstage(j.paths as string[])); }
      case "POST /git/branch": { const j = await body(req, SCHEMAS.branch); return reply(200, await service.gitBranch({ name: j.name as string, mode: j.mode as "create" | "switch" | "create-switch" })); }
      case "POST /git/commit": { const j = await body(req, SCHEMAS.commit); return reply(200, await service.gitCommit({ message: (j.message as string | undefined) || undefined, strict: j.strict as boolean | undefined })); }
      case "POST /git/push": { const j = await body(req, SCHEMAS.push); return reply(200, await service.gitPush({ remote: (j.remote as string | undefined) || undefined, branch: (j.branch as string | undefined) || undefined, setUpstream: j.set_upstream as boolean | undefined })); }
      case "GET /approvals": { const s = url.searchParams.get("status"); return reply(200, { approvals: service.approvals(s && ["pending", "approved", "denied", "expired"].includes(s) ? (s as "pending") : undefined) }); }
      case "POST /approvals/:id": { const j = await body(req, SCHEMAS.decide); if (!service.gateway.get(b2)) throw new HttpError(404, "not_found", "Unknown approval id."); return reply(200, await service.decide(b2, j.decision === "approve", "dashboard")); }
      case "GET /runs": return reply(200, { runs: service.runs() });
      case "POST /runs": { const j = await body(req, SCHEMAS.run); try { return reply(202, service.startRun({ request: j.request as string, maxRepairs: j.max_repairs as number | undefined, includeWorkingChanges: j.include_working_changes === true, edits: j.edits })); } catch (e) { throw new HttpError(409, "run_rejected", e instanceof Error ? e.message : String(e)); } }
      case "GET /runs/:id": {
        const r = service.getRun(b2); if (!r) throw new HttpError(404, "not_found", "Unknown run.");
        if (!c) return reply(200, r);
        if (c === "patch") { const p = service.patchOf(b2); if (p === null) throw new HttpError(404, "not_found", "No patch for this run."); return reply(200, null, { type: "text/plain; charset=utf-8", text: redactSecrets(p) }); }
        if (c === "report") return reply(200, null, { type: "text/markdown; charset=utf-8", text: renderReportMarkdown(r as RunReport) });
        if (c === "audit") return reply(200, service.auditOf(b2) ?? { records: [], verification: { ok: true, count: 0 } });
        throw new HttpError(404, "not_found", "Unknown run resource.");
      }
      default: throw new HttpError(404, "not_found", `No route for ${m} ${url.pathname}`);
    }
  }

  function serveStatic(pathname: string, res: http.ServerResponse, cors: Record<string, string>): void {
    if (!staticDir) return send(res, 200, null, cors, { type: "text/plain; charset=utf-8", text: "AETHER server is running. The API is under /api (bearer token required). Build the dashboard (npm run build:web) to serve it here, or open the web app and point it at this server.\n" });
    let rel: string; try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(400, "bad_path", "Bad path."); }
    if (rel.includes("\0")) throw new HttpError(400, "bad_path", "Bad path.");
    let file = path.resolve(staticDir, "." + path.posix.normalize("/" + rel));
    let real: string | null = null; try { real = fs.realpathSync(file); } catch { /* fall back below */ }
    if (!real || !(real === staticDir || real.startsWith(staticDir + path.sep)) || !fs.statSync(real).isFile()) { if (path.extname(rel)) throw new HttpError(404, "not_found", "Not found."); file = path.join(staticDir, "index.html"); real = file; } // SPA fallback only for extension-less routes
    const type = MIME[path.extname(real).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", ...cors });
    fs.createReadStream(real).pipe(res);
  }

  return { port, token, url: `http://127.0.0.1:${port}`, service, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }) };
}
