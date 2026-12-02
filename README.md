# AETHER — the haunted terminal

> *Resurrect your context. Bury the dead code.*

A CLI toolkit for lost context and dead code, now with an **autonomous engineering engine**. Seven rituals for the chores every codebase postpones, **offline first**: every ritual has a deterministic local engine, and the optional AI layer (Nebius, any OpenAI-compatible model) only improves the answer. Built for **Kiroween 2026**.

**What v4 adds, without removing anything:**

- **`aether run "<problem>"`** — investigate → plan → edit in an **isolated git worktree** → test → self-correct (bounded) → verify → security-review → ask before applying. Reports are generated from recorded facts, not model prose.
- **OATH is now a Git workflow assistant** — `status`, `add`, `unstage`, `branch`, `commit`, `push`, `ship`, and a guided 11-step flow. Real Git, argv-only, preview → approval → execute, never forced, secrets refused.
- **One brain, three doors** — the CLI, the MCP server (12 new tools for Kiro) and a local, token-authenticated **dashboard** use the same engine.
- **Adaptive memory** that only learns from *verified* outcomes, and an append-only, hash-chained **audit log** of everything an agent did.

```bash
npm run demo      # both workflows end to end, in a throw-away repo with a LOCAL bare remote (offline, ~15 s)
```

## Try it without installing

The site in [`web/`](web) is a React + TypeScript + Vite app (deployed to GitHub Pages by `.github/workflows/pages.yml`). It contains a **demo terminal** over a built-in sample project and a playground for your own input. Both run the same deterministic engines as the CLI, client-side; nothing is uploaded, and no real repository, remote or test run is involved. The **Dashboard** page is different: it shows only what your own local `aether serve` returns (see below).

```bash
cd web && npm ci && npm run dev      # http://localhost:5173
```

## Install the CLI

Requires Node 18+.

```bash
git clone https://github.com/Luvryon/AETHER.git && cd AETHER
npm install && npm run build && npm link
cp .env.example .env        # optional: add NEBIUS_API_KEY for the AI layer
```

## The commands

**The seven rituals** (all offline-capable; the AI layer is optional):

| Command | What it does |
|---|---|
| `aether "<anything>"` | Natural language picks the command (`--dry-run` to preview). It validates and previews; it **never commits, pushes or applies** on its own |
| `aether coffin "<note>"` | Saves branch, files, the exact line you last edited, a non-destructive git stash, a summary and your **open loops** (unpushed commits, staged-not-committed, verified runs awaiting apply) to `COFFIN.md` |
| `aether resurrect [--open] [--apply]` | Shows where you stopped and what is next, plus **live open loops**; `--open` reopens files, `--apply` restores the stash |
| `aether sweep [path] [--changed] [--ai] [--json] [--fail-on-dead]` | Unreferenced functions, classes and orphan files with `file:line` and confidence; `--changed` reports only on files you touched (references still counted project-wide) |
| `aether exorcise [--json] [--online] [--rewrite] [--apply]` | Deprecated packages and every import site; `--json` for tooling; AI rewrite is opt-in and writes to `.aether/exorcism/` first |
| `aether whisper "<error>"` or `cmd 2>&1 \| aether whisper` | Cause and fix for 25+ errors, offline; frames that point into your project show the failing code (`--no-context` to disable) |
| `aether oath …` | **Git workflow assistant** (below). The classic `aether oath "<msg>"`, `--no-commit`, `--force` and the `commit-msg` hook work exactly as before |
| `aether drift [--fix] [--ai] [--ci] [--json]` | Compares all `.env*` files and the variables code reads; also flags secret files **tracked by git** (already in history) |

**The engine:**

| Command | What it does |
|---|---|
| `aether run "<problem>" [--patch f.json] [--max-repairs n] [--yes-apply]` | The autonomous loop in an isolated worktree. With a model it writes the fix; with `--patch` it works fully offline. Applying the verified patch always needs approval |
| `aether apply <runId> [--yes]` · `aether runs` · `aether report <runId>` | Apply a verified run's patch, list runs and learned strategies, print the engineering report |
| `aether context [query] [--json]` | Codebase intelligence: structure, import graph, symbols, test commands, git state, and the files relevant to a question |
| `aether serve [--port n] [--allow-origin url]` | Local dashboard server: loopback only, bearer token, one workspace |
| `aether mcp` | MCP server for Kiro: the 7 original tools plus 12 engine/Git tools |

### OATH — Git workflow, step by step

```bash
aether oath                                  # guided 11-step flow (terminal): inspect → stage → review → branch → message → validate → commit → remote → branch → summary → push
aether oath status [--json]                  # branch, staged/unstaged/untracked/deleted, remotes, upstream, ahead/behind
aether oath add . | src/ | src/index.ts README.md   [--allow-sensitive .env] [--allow-oversize] [--dry-run]
aether oath add -i                                  # pick files from a list (terminal only; secrets unchecked, each needs its own yes)
aether oath unstage src/index.ts
aether oath branch feature/autopilot         # create;   --switch <name>;   --create-and-switch <name>
aether oath commit [-m "feat: add autonomous repair"] [--strict] [--yes]
aether oath push [origin [feature/autopilot]] [-u] [--fetch] [--dry-run] [--yes]
aether oath ship --all --branch feature/autopilot --remote origin [-m "…"] [--yes] [--dry-run]
```

Safety, enforced in code (`src/engine/policy.ts`, default deny) and covered by tests:

- Git runs through argv arrays with a hardened environment; AI text never becomes a command.
- **Never** executed: `push --force`/`--force-with-lease`/`+refspec`/`--delete`/`--mirror`, `reset --hard`, `clean -fd`, branch deletion, `checkout -- .`. They are denied even with an approval payload.
- `.env`, private keys, credentials and secret-looking content are **refused** when staging; only a human can approve them, by exact path. Staged diffs are re-scanned at commit time.
- A branch switch that would overwrite uncommitted work is blocked; nothing is ever discarded.
- Commit and push always show a preview and need approval (`--yes` is the explicit pre-approval; without a terminal and without `--yes` the command stops with exit code 2). Push targets are remote **names**, never URLs; credentials in remote URLs are never printed, logged or sent to a model.
- Non-fast-forward, auth, protected-branch and missing-remote failures are classified and explained.
- Every action is appended to `.aether/audit/*.jsonl` (hash-chained, secrets redacted).

## The autonomous engine

```
request ─▶ Investigator ─▶ Planner ─▶ baseline tests ─▶ Implementer ─▶ Tester ─┬─ pass ─▶ Security Reviewer ─▶ verify ─▶ approval ─▶ apply ─▶ report
                                                         ▲                       └─ fail ─▶ analyze ─▶ repair (≤ 5, bounded) ──┘
```

- **Specialist agents with explicit roles.** Each has a tool allowlist (`ROLE_TOOLS`); an out-of-role call is blocked and audited. They share one typed run context.
- **Model output is untrusted.** Plans and edits are parsed and validated (`validatePlan`, `validateEdits`) before anything acts; invalid output falls back to the deterministic path.
- **Honest about offline.** Investigation, planning, testing and review are deterministic. *Writing code* needs a model (or `--patch`); without either the run ends `needs_implementer` and says so.
- **Verification is not self-assessment.** `verified` means the project's own tests/builds exit 0, nothing that passed in the **baseline** fails now, and the diff has no high-severity finding. No tests detected ⇒ `unverified`.
- **Adaptive memory** (`.aether/memory/`): strategy scores move only on verified runs; notes from a model stay *unverified* (never shown to a model) until a verified run confirms them; "verified" is HMAC-signed with a key outside the repo, so a hostile repository cannot forge it. Secrets are never stored.

### Isolation: what is and is not claimed

Edits happen in a detached **git worktree** outside your working tree, through a realpath-confined filesystem API (no traversal, symlink escape, `.git` or secret files), and commands run from an **allowlist** with a scrubbed environment (no API keys), timeout and output cap. Your files change only through an approved, previewed apply, and a patch overlapping uncommitted work is refused.

**OS jail (Linux).** When a live probe proves it works on your machine, commands also run in new user/mount/PID/network namespaces with no capabilities: no network, no host processes, a read-only filesystem except the workspace, and your real HOME hidden. `aether run --os-jail require` refuses to run without it; `--os-jail off` disables it. Every report, the dashboard and `/health` say whether it was active.

**It is not a container or VM.** Files outside your HOME stay readable, a kernel bug could escape it, and on macOS, Windows or hardened kernels it is unavailable and only workspace isolation applies. Do not run untrusted repositories without a container or VM in that case.

## Dashboard

```bash
npm run build && npm --prefix web ci && npm --prefix web run build
aether serve            # prints http://127.0.0.1:7777 and a one-time token; serves web/dist
# or, for the Vite dev server:  aether serve --allow-origin http://localhost:5173   and open …/#/dashboard
```

The dashboard displays **only what the server returns**: plans, agent activity, attempts, test results, security findings, diffs, approvals (approve/deny with exact previews), audit verification, run history and memory. It connects only to loopback addresses; the token lives in memory. Server: loopback bind, bearer token (constant-time), `Host`/`Origin` allowlists, JSON-only ≤ 1 MB bodies, one workspace root, auth lockout.

**Real-browser check (optional).** `e2e/` drives this dashboard in headless Chrome against a real `aether serve`, a temp repo and a local bare remote, and checks every result on the host (git, the remote), not just on the page: `npm run build && npm --prefix web run build && cd e2e && npm i && npm test` (set `CHROME_PATH` to use your own Chrome; otherwise `@sparticuz/chromium` supplies one on Linux x64). It is not part of `npm test`/CI because it needs a Chrome binary.

## Use AETHER inside Kiro (MCP)

`.kiro/settings/mcp.json` registers the server for this workspace. Tools are confined to the workspace the server starts in (override with `AETHER_MCP_ROOT`). `.kiro/steering/session.md` tells Kiro to call `aether_resurrect` at the start of a session and `aether_coffin` when you stop.

Engine tools (strict JSON schemas, every argument validated, redacted output): `aether_context`, `aether_git_status`, `aether_git_stage`, `aether_git_unstage`, `aether_git_branch`, `aether_git_commit`, `aether_git_push`, `aether_run_start`, `aether_run_status`, `aether_runs`, `aether_approvals`, `aether_approve`.

**Approvals.** `aether_git_commit`, `aether_git_push` and a run's apply step return `status: "pending_approval"` with the exact preview and do nothing until `aether_approve`. Only read-only tools are in `autoApprove` (a test enforces it), so Kiro asks you before `aether_approve` runs. That human prompt is the gate: an MCP client that auto-approves every tool would defeat it, so don't. `.kiro/steering/git-safety.md` tells the agent the rules.

## Built with Kiro

Specs (EARS requirements, design, tasks, audit — see [`.kiro/specs/aether-engine`](.kiro/specs/aether-engine)), steering (`architecture.md`, `git-safety.md`, …), hooks (security regression check, engine tests, an approval-gated ship flow) and the MCP config live in [`.kiro/`](.kiro). The v4 specs, steering and hooks were written by the AI assistant that implemented this upgrade, outside the Kiro IDE; they are Kiro-format files you can open in Kiro, not a record of Kiro having run. Two third-party skills are installed under `.kiro/skills/` (pinned by commit and hash in `skills-lock.json`; `npx skills add <repo> -a claude-code` adds a Claude Code copy):

- **design-taste-frontend** ([Taste Skill](https://www.tasteskill.dev)) guided the site: palette and type from its `brand` dealer, its two dealt scroll moments (`line-carries-colour`, `word-highlight`), and its copy rules, checked with `npm run copy:lint`. That linter ships inside the skill folder, which is not part of this archive, so the "0 failures" result could not be re-verified here; `npm run copy:md` (the first half of the command) works again.
- **security-audit** ([Cloudflare](https://github.com/cloudflare/security-audit-skill)) guided the review in [SECURITY.md](SECURITY.md): six findings reproduced, fixed and covered by regression tests.

## Architecture

`src/core/*` holds **pure** engines (whisper, oath, drift, sweep, exorcise, coffin, router, redact, gitparse). The CLI, the MCP server and the web app all run that same code; the web app imports it directly through the `@core` alias.

`src/engine/*` is the shared runtime (context, providers, agents, sandbox, approval gateway, audit, memory, runner, `git/` for OATH, `service.ts` as the one facade behind MCP and HTTP). Layers only point one way: `core → lib → engine → commands / server / mcp → web`. The engine never prints; adapters never decide. Details: [`.kiro/steering/architecture.md`](.kiro/steering/architecture.md) and [`.kiro/specs/aether-engine/design.md`](.kiro/specs/aether-engine/design.md).

## Development

```bash
npm test            # CLI + engine: end-to-end, property-based (fast-check), security, OATH on temp repos and LOCAL bare remotes, run loop, MCP, server, rituals, demo
npm run test:web    # web: shell engine, full-app smoke tests and the dashboard (jsdom)
npm run demo        # both definition-of-done workflows against a throw-away repo
cd web && npm run build && npm run copy:lint
```

## Security

See [SECURITY.md](SECURITY.md): the v3 review (six findings, one high), the v4 engine threat model, defects found while building it, and what is **not** covered (notably: the OS jail is Linux-only, probe-gated and not a container or VM).

## Credits

Halloween artwork supplied by the author; **fill in each file's source and license in [`web/src/assets/CREDITS.md`](web/src/assets/CREDITS.md) before submitting**. GSAP is used under its standard no-charge license. Fonts: Gabarito, Figtree, DM Mono (SIL OFL, via Fontsource).

MIT licensed.
