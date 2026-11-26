# Security

## Reporting

Please open a private security advisory on the repository (Security → Report a vulnerability) instead of a public issue.

## Security review (v3.1)

**Method.** A focused review that follows the Cloudflare [`security-audit`](https://github.com/cloudflare/security-audit-skill) skill's *guidance* mode (it is installed under `.kiro/skills/`): map the trust boundaries, hunt the attack classes that apply, and count a hypothesis as a finding only after reproducing it with a local proof of concept against the code as it was. Every finding below was reproduced, fixed, and is now pinned by a regression test in `test/security.test.js`.

**What this is not.** It is not the skill's full six-phase audit: there were no independent sub-agents re-verifying each finding, and no OS-level sandbox. Treat it as one careful engineer's review, not a certification.

### Trust boundaries

| Boundary | Untrusted input |
|---|---|
| A repository you run AETHER in | `.env`, `package.json`, file names and contents, `.aether/coffin.json` |
| The model endpoint | receives diffs and errors; returns text that is shown or written to files |
| An MCP client (an LLM agent) | tool arguments, which may have been shaped by untrusted content the agent read |
| The browser | whatever the visitor types into the terminal and playground |
| Supply chain | npm dependencies, vendored/installed third-party skills |

### Findings

| # | Severity | Finding | Proof of concept (against v3.0) | Fix |
|---|---|---|---|---|
| F1 | **High** | A `.env` inside an untrusted repo could set `AETHER_BASE_URL`, so the CLI sent the **user's real API key** and the diff to an attacker's server | A local listener received `Authorization: Bearer <victim key>` and the diff | `AETHER_BASE_URL`, `NEBIUS_MODEL`, `AETHER_TIMEOUT_MS` are read from the real environment only; non-https, non-local URLs are refused |
| F2 | Medium | Secrets in the working tree (`STRIPE_SECRET=sk_live_…`, URL credentials) were sent verbatim to the model | The same listener received the literal secret | `redactSecrets` scrubs keys, tokens, private keys, URL credentials and `*_SECRET/_TOKEN/_PASSWORD` assignments before anything leaves; `exorcise --rewrite` skips files that contain secrets. Property-based tests found and closed a gap (a prefixed token glued to other text was missed) |
| F3 | Medium | MCP argument injection: a tool argument equal to an option name was parsed as an option | `aether_oath {message:"--install-hook"}` wrote `.git/hooks/commit-msg` | Every positional argument is passed after `--` |
| F4 | Medium | MCP workspace escape: `cwd`/`path` could point anywhere the user can write | With the server rooted in A, `aether_drift {fix:true, cwd:B}` created `B/.env.example` | Tools are confined to the server's workspace (or `AETHER_MCP_ROOT`) by `realpath`, so symlinks cannot smuggle a call out |
| F5 | Low–Medium | Terminal escape injection: file names and strings from the repo were printed raw (OSC title/clipboard, cursor tricks) | `sweep` printed a raw `ESC ] 0 ; …` from a file name | A console guard strips everything except text and colour (SGR) |
| F6 | Low | `.aether/coffin.json` from a repo was trusted: control characters printed, `files[]` could point outside the project, `stash` was passed to git | Control sequences from the file reached the terminal | The file is re-typed field by field, paths must stay inside the project (and be shell-safe on Windows), the stash must be a commit hash |

### Hardening (no reproducible exploit, fixed anyway)

- The `commit-msg` hook script single-quote-escapes the Node and CLI paths.
- `exorcise --online` only requests names that match the npm package-name grammar.
- `resurrect --open` refuses names a Windows shell could interpret. **Not verified on Windows**: the `shell: true` path was reviewed but never executed.

### Browser app

- Terminal and playground output is a list of typed text segments rendered as React text nodes; there is no `innerHTML`/`dangerouslySetInnerHTML` anywhere. A test types `<img onerror>` and `<script>` into the terminal and asserts nothing becomes an element.
- Everything runs client-side; nothing is uploaded. State is kept in `localStorage` and re-validated on load.
- Redirect targets in the virtual shell reject `..`.

### Supply chain

- `npm audit` is clean for the CLI and the web app at the time of writing and runs in CI.
- Dependencies are locked (`package-lock.json`), GSAP is installed from npm under its standard no-charge licence.
- **Third-party agent skills are installed in the repository** (`.kiro/skills`, pinned by commit and content hash in `skills-lock.json`). They are instructions and scripts you did not write. Notably, `design-taste-frontend` registers a **`Stop` hook** that runs its `gate.mjs` with Node whenever a Claude Code turn ends. Kiro does not run that frontmatter hook, and the Claude Code copy was deliberately not committed, but review `.kiro/skills/*` before installing the skill for an agent that honours skill hooks, and delete the folder if you do not want it. It is also large (about 40 MB of bundled photos and icons).
- CI actions are referenced by major version with least-privilege `permissions`. Pinning them to commit SHAs is the next step.

### Known limits

- `exorcise --apply` writes AI output to your files after a clean-git check and, for JavaScript, a syntax check. Other languages are not syntax-checked: review the diff.
- `sweep` is textual analysis; dynamic dispatch and reflection can hide usages (it says so, and labels confidence).
- Prompt injection that merely changes what the model *says* is not treated as a vulnerability here; the boundary that matters is what the CLI does with that text (it never executes it, and writes it to files only on explicit `--apply`).
