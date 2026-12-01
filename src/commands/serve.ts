import * as fs from "fs";
import * as path from "path";
import { Command } from "commander";
import { theme, header, ok, warn, note, fail } from "../lib/ui";
import { startServer } from "../server";
import { gitRun } from "../lib/git";

export const serveCommand = new Command("serve").description("🖥  Local engineering dashboard server (loopback only, token-authenticated, one workspace)")
  .option("--port <n>", "port (default 7777; 0 = any free port)", (v) => Math.max(0, Math.min(65535, parseInt(v, 10) || 0)), 7777)
  .option("--root <dir>", "workspace to operate on (default: this repository)")
  .option("--allow-origin <origin...>", "also allow this browser origin (e.g. the Vite dev server http://localhost:5173)")
  .option("--no-static", "do not serve the built dashboard (web/dist)")
  .action(async (o: { port: number; root?: string; allowOrigin?: string[]; static: boolean }) => {
    const start = path.resolve(o.root ?? process.cwd());
    if (!fs.existsSync(start)) { fail(`No such directory: ${start}`); process.exitCode = 1; return; }
    const top = gitRun(["rev-parse", "--show-toplevel"], { cwd: start, readOnly: true });
    const root = top.ok ? top.stdout.trim() : start;
    if (!top.ok) warn("Not a git repository: context works, but runs and Git operations will be refused.");
    let srv;
    try { srv = await startServer({ root, port: o.port, allowOrigins: o.allowOrigin, staticDir: o.static ? path.join(__dirname, "..", "..", "web", "dist") : null }); }
    catch (e) { fail(e instanceof Error ? e.message : String(e)); process.exitCode = 1; return; }
    header("🖥", "AETHER · DASHBOARD SERVER", "Real engine, real execution — nothing simulated", theme.brand);
    ok(`Listening on ${theme.brand.bold(srv.url)} (loopback only)`);
    console.log(`  ${theme.warn("▲")} Token ${theme.accent.bold(srv.token)}`);
    note("Every API call needs this token. Keep it private; it dies with this process.");
    note(`Workspace: ${root}`); note(`Provider: ${srv.service.provider.id}${srv.service.provider.available() ? "" : " (offline: deterministic analysis only)"}`);
    if (o.allowOrigin?.length) note(`Allowed browser origins: ${o.allowOrigin.join(", ")}`);
    note("Ctrl-C to stop.");
    const stop = (): void => { void srv.close().then(() => process.exit(0)); };
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
    await new Promise<void>(() => { /* serve until killed */ });
  });
