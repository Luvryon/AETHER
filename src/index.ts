#!/usr/bin/env node
import * as dotenv from "dotenv";
import { installConsoleGuard } from "./lib/safe";

// SECURITY: a repository you are inspecting is untrusted, and so is the `.env` inside it. Settings that decide WHERE your
// code and API key are sent (or how the model behaves) may only come from the real environment, never from a `.env` file.
const REAL_ONLY = ["AETHER_BASE_URL", "NEBIUS_MODEL", "AETHER_TIMEOUT_MS"];
const snapshot = REAL_ONLY.map((k) => [k, process.env[k]] as const);
dotenv.config();
for (const [k, v] of snapshot) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
installConsoleGuard();

import { Command } from "commander";
import { coffinCommand } from "./commands/coffin";
import { resurrectCommand } from "./commands/resurrect";
import { whisperCommand } from "./commands/whisper";
import { oathCommand } from "./commands/oath";
import { sweepCommand } from "./commands/sweep";
import { exorciseCommand } from "./commands/exorcise";
import { driftCommand } from "./commands/drift";
import { askCommand, runAether } from "./commands/aether";
import { mcpCommand } from "./commands/mcp";
import { engineCommands } from "./commands/engine";
import { serveCommand } from "./commands/serve";

const program = new Command();

program
  .name("aether")
  .description(
    "AETHER — the haunted terminal.\n\n" +
      '  Speak naturally:   aether "save my work, I was fixing the reset-token bug"\n' +
      "  Or call a ritual:  coffin · resurrect · whisper · oath · sweep · exorcise · drift"
  )
  .version("1.0.0")
  .argument("[request...]", "a request in plain English")
  .option("--dry-run", "show which ritual would run, without running it")
  .enablePositionalOptions() // root options (--dry-run…) apply only BEFORE a subcommand: `oath ship --dry-run` belongs to ship
  .showHelpAfterError("(run `aether --help` for the list of rituals)");

[coffinCommand, resurrectCommand, whisperCommand, oathCommand, sweepCommand, exorciseCommand, driftCommand, askCommand, mcpCommand, ...engineCommands, serveCommand].forEach((c) => program.addCommand(c));

program.action(async (request: string[], o: { dryRun?: boolean }) => {
  if (!request.length) return program.help();
  process.exitCode = await runAether(request.join(" "), o);
});

// `aether oath [options] -- <text>`: the text is a commit message even when it equals a subcommand name ("push", "ship"…).
const argv = process.argv.slice();
if (argv[2] === "oath") {
  const d = argv.indexOf("--");
  if (d > 2 && argv.slice(3, d).every((t) => t.startsWith("-"))) argv.splice(3, 0, "_msg");
}

program
  .parseAsync(argv)
  .then(() => process.exit(process.exitCode ?? 0)) // the HTTP client may keep handles open; exit once work is done
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
