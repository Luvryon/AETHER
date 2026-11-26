# AETHER — the haunted terminal

A CLI toolkit for lost context and dead code. Seven commands for the chores every codebase postpones, **offline first**: every command has a local engine, and the optional AI layer (Nebius, any OpenAI-compatible model) only improves the answer. Built for **Kiroween 2026**.

## Try it without installing

The site in [`web/`](web) is a React + TypeScript + Vite app (deployed to GitHub Pages by `.github/workflows/pages.yml`). It contains a **real, typeable terminal** over an in-memory project and a playground for your own input. Both run the same engines as the CLI, client-side; nothing is uploaded.

```bash
cd web && npm ci && npm run dev      # http://localhost:5173
```

## Install the CLI

Requires Node 18+.

```bash
git clone https://github.com/YOUR-USERNAME/AETHER.git && cd AETHER
npm install && npm run build && npm link
cp .env.example .env        # optional: add NEBIUS_API_KEY for the AI layer
```

## The commands

| Command | What it does |
|---|---|
| `aether "<anything>"` | Natural language picks the command (`--dry-run` to preview) |
| `aether coffin "<note>"` | Saves branch, files, the exact line you last edited, a non-destructive git stash and a summary to `COFFIN.md` |
| `aether resurrect [--open] [--apply]` | Shows where you stopped and what is next; `--open` reopens files at those lines, `--apply` restores the stash |
| `aether sweep [path] [--ai] [--json] [--fail-on-dead]` | Unreferenced functions, classes and orphan files (JS/TS/Python/PHP) with `file:line` and confidence |
| `aether exorcise [--online] [--rewrite] [--apply]` | Deprecated packages in `package.json` / `requirements.txt` and every import site; AI rewrites the code and a test |
| `aether whisper "<error>"` or `cmd 2>&1 \| aether whisper` | Cause and fix for 25+ errors, offline |
| `aether oath "<msg>"` · `--install-hook` | Rejects "fix bug", offers three better messages, installs as a git `commit-msg` hook |
| `aether drift [--fix] [--ai] [--ci]` | Compares all `.env*` files and the variables code reads; writes a safe `.env.example` |
| `aether mcp` | MCP server: seven tools so Kiro can freeze/restore its own session, hunt dead code, judge commits |

## Use AETHER inside Kiro (MCP)

`.kiro/settings/mcp.json` registers the server for this workspace. Tools are confined to the workspace the server starts in (override with `AETHER_MCP_ROOT`). `.kiro/steering/session.md` tells Kiro to call `aether_resurrect` at the start of a session and `aether_coffin` when you stop.

## Built with Kiro

Specs (EARS requirements, design, tasks), steering, hooks and the MCP config live in [`.kiro/`](.kiro). Two third-party skills are installed under `.kiro/skills/` (pinned by commit and hash in `skills-lock.json`; `npx skills add <repo> -a claude-code` adds a Claude Code copy):

- **design-taste-frontend** ([Taste Skill](https://www.tasteskill.dev)) guided the site: palette and type from its `brand` dealer, its two dealt scroll moments (`line-carries-colour`, `word-highlight`), and its copy rules, enforced with `npm run copy:lint` (0 failures).
- **security-audit** ([Cloudflare](https://github.com/cloudflare/security-audit-skill)) guided the review in [SECURITY.md](SECURITY.md): six findings reproduced, fixed and covered by regression tests.

## Architecture

`src/core/*` holds **pure** engines (whisper, oath, drift, sweep, exorcise, coffin, router, redact). The CLI, the MCP server and the web app all run that same code; the web app imports it directly through the `@core` alias.

## Development

```bash
npm test            # CLI: end-to-end, property-based (fast-check) and security regression tests
npm run test:web    # web: shell engine + full-app smoke tests (jsdom, reduced and full motion)
cd web && npm run build && npm run copy:lint
```

## Security

See [SECURITY.md](SECURITY.md): the review, six findings (one high), what was fixed, and what is not covered.

## Credits

Halloween artwork supplied by the author; **fill in each file's source and license in [`web/src/assets/CREDITS.md`](web/src/assets/CREDITS.md) before submitting**. GSAP is used under its standard no-charge license. Fonts: Gabarito, Figtree, DM Mono (SIL OFL, via Fontsource).

MIT licensed.
