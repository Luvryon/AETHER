import { Command } from "commander";
import { callAI } from "../services/ai";
import { theme, header, step, warn, note, rule, hasAI, noAIHint, type ExitCode } from "../lib/ui";

import { localWhisper } from "../core/whisper";
import { redactSecrets } from "../core/redact";
import { ProjectContext } from "../engine/context";
import { classifyFailure } from "../engine/agents";
export { localWhisper };

export interface Frame { file: string; line: number; snippet: { n: number; text: string; hit: boolean }[] }
const FRAME = /([\w./@\\:-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|php|go|rs|rb|java)):(\d+)/g;
/** Finds `file:line` frames in an error that point at files of THIS project and returns the code around them. Offline, deterministic, bounded. */
export function locateFrames(error: string, root: string, max = 3): Frame[] {
  if (!FRAME.test(error)) { FRAME.lastIndex = 0; return []; }
  FRAME.lastIndex = 0;
  const ctx = ProjectContext.build(root); const rels = ctx.files.map((f) => f.rel);
  const out: Frame[] = []; const seen = new Set<string>();
  for (const m of error.matchAll(FRAME)) {
    if (out.length >= max) break;
    let p = m[1].replace(/\\/g, "/"); if (p.includes("node_modules/") || p.startsWith("node:")) continue;
    if (p.startsWith(root.replace(/\\/g, "/") + "/")) p = p.slice(root.length + 1);
    p = p.replace(/^\.\//, "");
    const hit = rels.includes(p) ? p : rels.filter((r) => p.endsWith("/" + r) || r.endsWith("/" + p));
    const rel = typeof hit === "string" ? hit : hit.length === 1 ? hit[0] : null;
    const line = Number(m[2]); const text = rel ? ctx.text(rel) : null;
    if (!rel || text === null || seen.has(rel + line)) continue;
    seen.add(rel + line);
    const lines = text.split("\n");
    out.push({ file: rel, line, snippet: lines.slice(Math.max(0, line - 3), line + 2).map((t, i) => ({ n: Math.max(0, line - 3) + i + 1, text: redactSecrets(t).slice(0, 160), hit: Math.max(0, line - 3) + i + 1 === line })) });
  }
  return out;
}

// ─── Core ──────────────────────────────────────────────────────────────────────

export async function runWhisper(error: string, opts: { lang?: string; context?: boolean } = {}): Promise<ExitCode> {
  header("👂", "ERROR TRANSLATOR", "From ghost-speak to human", theme.info);
  const preview = error.length > 400 ? error.slice(0, 400) + "…" : error;
  console.log(theme.dim("  Heard:"));
  preview.split("\n").slice(0, 8).forEach((l) => console.log(theme.dim.italic("    " + l)));
  console.log();

  // Where it happened: frames that point into THIS project, with the surrounding code (shown locally; also given to the AI, redacted).
  const frames = opts.context === false ? [] : locateFrames(error, process.cwd());
  if (frames.length) {
    console.log(theme.info.bold("  Where it happened"));
    for (const f of frames) { console.log(theme.dim(`    ${f.file}:${f.line}`)); f.snippet.forEach((l) => console.log(l.hit ? theme.bad(`    ▶ ${String(l.n).padStart(4)}  ${l.text}`) : theme.dim(`      ${String(l.n).padStart(4)}  ${l.text}`))); }
    console.log();
  }
  const kind = classifyFailure(error, false);
  if (kind !== "unknown") note(`Failure class: ${kind.replace("_", " ")}`);
  const codeContext = frames.length ? "\n\nCode around the failing lines:\n" + frames.map((f) => `${f.file}:${f.line}\n${f.snippet.map((l) => `${l.n}: ${l.text}`).join("\n")}`).join("\n---\n") : "";

  let cause = "";
  let fix = "";
  let aiText: string | null = null;

  if (hasAI()) {
    step("The ghost is deciphering the curse…");
    try {
      const lang = opts.lang === "id" ? "Bahasa Indonesia" : "English";
      aiText = await callAI(
        `You are a calm senior developer. Translate the error into plain ${lang}. ` +
          "Reply in exactly two short parts: 'CAUSE: …' (what happened and why, in the user's likely context) " +
          "and 'FIX: …' (the most likely concrete fix; mention a code snippet only if it is short). No preamble.",
        error.slice(0, 4000) + codeContext,
        0.3
      );
    } catch (err) {
      warn(`AI unavailable (${err instanceof Error ? err.message : String(err)}) — using the local grimoire.`);
    }
  } else noAIHint("translating with the built-in pattern grimoire");

  if (aiText) {
    const c = aiText.match(/CAUSE:\s*([\s\S]*?)(?:\n\s*FIX:|$)/i);
    const f = aiText.match(/FIX:\s*([\s\S]*)$/i);
    cause = c ? c[1].trim() : aiText.trim();
    fix = f ? f[1].trim() : "";
  } else {
    const local = localWhisper(error);
    if (local) ({ cause, fix } = local);
  }

  rule(theme.info);
  if (!cause) {
    warn("This curse isn't in the grimoire yet.");
    note("Add NEBIUS_API_KEY to .env for AI translation of any error.");
  } else {
    console.log();
    console.log(theme.info.bold("  What happened"));
    console.log("  " + cause);
    if (fix) {
      console.log();
      console.log(theme.ok.bold("  How to fix it"));
      console.log("  " + fix);
    }
    console.log();
  }
  rule(theme.info);
  console.log();
  return cause ? 0 : 1;
}

/** Reads piped stdin (e.g. `npm run build 2>&1 | aether whisper`). */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf-8").trim();
}

export const whisperCommand = new Command("whisper")
  .description("👂 Translate a cryptic error into plain language (argument or piped stdin)")
  .argument("[error...]", "the error text (or pipe it in)")
  .option("-l, --lang <code>", "language of the AI explanation: en | id", "en")
  .option("--no-context", "do not look up file:line frames in this project")
  .action(async (parts: string[], o: { lang: string; context: boolean }) => {
    const text = parts.join(" ").trim() || (await readStdin());
    if (!text) {
      warn('Nothing to translate. Usage: aether whisper "<error>"  or  cmd 2>&1 | aether whisper');
      process.exitCode = 1;
      return;
    }
    process.exitCode = await runWhisper(text, { lang: o.lang, context: o.context });
  });
