# Security

## Reporting

Please open a private security advisory on the repository (Security → Report a vulnerability) instead of a public issue.

## Security review (v3.1)

**Method.** A focused review that follows the Cloudflare [`security-audit`](https://github.com/cloudflare/security-audit-skill) skill's *guidance* mode (it is installed under `.kiro/skills/`): map the trust boundaries, hunt the attack classes that apply, and count a hypothesis as a finding only after reproducing it with a local proof of concept against the code as it was. Every finding below was reproduced, fixed, and is now pinned by a regression test in `test/security.test.js`.

**What this is not.** It is not the skill's full six-phase audit: there were no independent sub-agents re-verifying each finding, and no OS-level sandbox (the v5 OS jail is covered in the section below). Treat it as one careful engineer's review, not a certification.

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

## Security review (v4.0 — engine, OATH, server)

**Method.** Same as v3: map the trust boundaries, then count a hypothesis as a finding only after reproducing it. This time the reproductions were written as tests first (`test/engine-core.test.js`, `oath-git.test.js`, `engine-run.test.js`, `interfaces.test.js`). It is still one engineer's review with no independent re-verification and no OS-level sandbox; it is not a certification.

### New trust boundaries

| Boundary | Untrusted input | Controls |
|---|---|---|
| **Model output** (plans, edits, commit messages) | Anything the model returns, including text steered by repository content (prompt injection) | Parsed into typed structures and validated (`validatePlan`, `validateEdits`); actions are typed objects, never strings; policy is code with default deny; invalid output falls back to the deterministic path |
| **Agent actions** | A confused or manipulated agent | Per-role tool allowlists (violations blocked + audited); realpath-confined filesystem (traversal, absolute paths, NUL, symlinks, `.git`, secret files refused); command allowlist as argv with a scrubbed environment, timeout and output cap; edits only in a detached worktree |
| **Git operations** | Branch names, paths, remote names, model text | `GitExec` is the only door: argv arrays, `GIT_LITERAL_PATHSPECS`, `core.fsmonitor=false`, no pager/prompts, policy classification (`auto`/`approve`/`deny`), audit. `--force*`, `+refspec`, `--delete`, `--mirror`, URL push targets, `reset`, `clean`, `checkout`, branch deletion are `deny` and cannot be approved |
| **Secrets** | `.env`, keys, tokens in files, diffs, remote URLs | Secret-class paths never enter model context, the sandbox write path, staging (without exact-path human approval), memory or the audit log; staged diffs are re-scanned at commit; URL credentials are stripped before display, logging or model context |
| **MCP client** (a model) | Tool arguments | JSON-schema validation with `additionalProperties:false`; mutating tools return `pending_approval`; `aether_approve` and every mutating tool are excluded from `autoApprove` (a test enforces this); callers can never override the secret guard |
| **Local server** | Any web page the user visits, other local users/processes | Loopback bind; 256-bit bearer token (constant-time compare); `Host` allowlist (DNS rebinding); `Origin` allowlist with explicit `--allow-origin`; JSON-only ≤ 1 MB; schema validation; single workspace root; static serving confined to `web/dist` (symlinks and traversal refused); auth lockout |
| **Memory file** (`.aether/memory`) | Lives in the repository, so it is attacker-controlled | Every field re-typed and capped; "verified" is an HMAC with a per-user key stored **outside** the repo, so forged entries are demoted; only verified notes ever reach a model, labelled as data; notes containing secrets are dropped whole |

### Defects found while building v4

All were reproduced by a failing test, fixed, and are pinned by regression tests. Items 1–2 never shipped in a release; 3–4 existed in v3.0.

| # | Severity | Defect | Fix |
|---|---|---|---|
| V1 | **High** | Commander recognised the parent's options (`--dry-run`, `--strict`, `--force`) after a subcommand: `oath ship --dry-run` **executed** instead of planning, and `oath commit --strict` silently lost strictness | `enablePositionalOptions()` on the root and on `oath`; regression tests for both |
| V2 | **High** | A message after `--` that equals a subcommand name was dispatched as that subcommand: `aether_oath {message:"push"}` would have run `oath push` (same class as F3) | Hidden `_msg` route for `oath … -- <text>`; tests for `push`, `ship`, `commit`, `add`, `status`, `branch` via CLI and MCP |
| V3 | **High** | `aether "commit: …"` (natural language, offline or AI-routed) created a real commit with no diff review or confirmation | The router only validates and previews; committing needs `aether oath commit` and an approval |
| V4 | Medium | `changedFiles()` mis-parsed non-ASCII/quoted file names and `git()` swallowed exit codes and stderr (staging by path and push diagnostics would have been wrong) | NUL-delimited parsing; structured `gitRun()` with redacted stderr |
| V5 | Medium | A run's stored status lagged behind its real state, and approvals were missing from the run's own audit log | `persist()` on every state change; approvals appended to the run audit; late `aether apply` updates the run record |
| V6 | Low | A memory note that contained a secret was stored in redacted form | The whole note is dropped |

### Known limits (v4)

- **OS jail: real but partial, Linux only.** `aether run` (default `--os-jail auto`) runs every sandboxed command (not `git`; see below) inside new user, mount, PID and network namespaces with all capabilities dropped and `no_new_privs`: no network (loopback only), no view of host processes, every mount read-only except the workspace and its scratch HOME/TMPDIR, your real HOME (`~/.ssh`, `~/.aws` …) hidden behind an empty tmpfs, and a shared `node_modules` read-only. It is enabled **only if a live probe passes on the current machine**: the probe runs the jail and tries to escape (write outside, re-mount read-write, read a hidden HOME, signal a host process, keep a capability); it was mutation-tested (removing each protection makes the probe fail). `--os-jail require` refuses to run without it; with `auto` an unavailable jail is reported loudly in every report, dashboard and `/health`, and commands then run with workspace isolation only.
- **What the OS jail is not.** It is not a container or VM: files outside your HOME (e.g. `/etc`) stay readable; a kernel vulnerability could escape it; CPU/memory are bounded only by `prlimit` (and only where that exists); the command runs as an unmapped namespace root with no capabilities (some tools behave differently as uid 0). `git` commands run outside the jail because they must update `.git/worktrees`; they are policy-validated (no force, no hooks, no config writes). Where namespaces are unavailable (macOS, Windows, many default containers, hardened kernels) only workspace isolation applies; run untrusted repositories inside a container or VM there. Tests that open local sockets need `python3` (it brings the loopback interface up).
- Approvals from MCP rely on the MCP client asking you before `aether_approve`. A client configured to auto-approve every tool defeats that gate (the shipped `mcp.json` does not).
- The dashboard token is printed to your terminal and lives in the browser tab's memory. Anyone who can read your terminal or process list can use it. It is not a multi-user system.
- A model can still write a *plausible but wrong* fix; verification is only as strong as the project's tests. A run with no detectable tests ends `unverified`.
- `.aether/audit` is tamper-**evident** (hash chain), not tamper-proof: someone with write access can delete the whole file.
- Not verified on Windows: the `prlimit`/process-group kill path, `resurrect --open`'s `shell:true` path, and symlink handling in the sandbox.
- Secret detection is pattern-based (`redactSecrets`, secret-class paths); novel formats can slip through. It is a safety net, not a guarantee.


## v5: OS jail (added in the continuation session)

**Defect found while building it (and fixed):** the first version passed its own probe but a command that wrote a *relative* file in the workspace got `EROFS`: the process's cwd still pointed at the original, now read-only mount underneath the new bind mount. The probe only wrote via absolute paths. Fixed with `cd "$W"` after mounting; the probe now also writes a relative file from the same cwd, and a mutation test proves it catches the bug. The demo and the 169 earlier tests did not catch it because none of their commands wrote files.

**Evidence** (`test/os-jail.test.js`): attacks run from inside the jail with host-side witnesses checked afterwards (an outside file, a symlink escape, a listening host socket, a host process, a fake `~/.ssh`), plus a positive-control run with the jail off in which the same attacks succeed. Also covered: relative and TMPDIR writes still work, `npm test` runs, exit codes pass through, timeouts kill the process tree, a read-only `node_modules`, hostile workspace paths (spaces, quotes, `$(…)`), policy applied before the jail, loud fallback, and the audit log recording which commands ran jailed. Tests that need namespaces are skipped, never faked, on hosts where the probe fails.

**Second defect found in the continuation session (fixed):** when a provider answered 401 and its error body echoed the API key, a key in a format the redaction patterns did not recognise reached the error text recorded in run reports. `redactSecrets` (used by the audit log, reports, the server and MCP) now also removes the exact value of any credential-named environment variable (`*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`…, 12+ characters). Reproduced first by `test/provider-http.test.js`, which exercises the real provider against a local misbehaving server; unit-tested in `test/security.test.js`.

**Third defect class found by driving the real dashboard in a real browser (fixed):** the run-history list reported a verified run as `running · starting` until its apply approval was decided, hiding the result a person was being asked to approve. Also "Stage all" refused outright when an untracked `.env` existed (safe, but the button was unusable); the dashboard now has an explicit **Stage all except secrets** that stages everything else, never the secret-class files, and lists what it kept out. It is not an override: naming a secret path is still refused, and the flag only applies to `all`. See `e2e/` and `test/interfaces.test.js`.


## Security review (v5.1 — P9 hardening)

**Method.** Audit of the v5 code, not of its documentation: each suspected weakness was reproduced with a proof of concept against the
unmodified build *before* a fix was written (`.kiro/specs/aether-security/design.md`), the fix was pinned by a regression test, and each
fix was then **reverted in the compiled output to confirm its test fails** (mutation check). Full model: [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md).
Suites: `test/security-p9.test.js` (31 tests), `test/p9-sandbox.test.js` (15 tests); the whole suite is 233 tests.

**What this is not.** One reviewer, no independent verification, no fuzzing campaign, no penetration test of the HTTP server beyond the canary
and auth tests. Nothing below is claimed for macOS or Windows. Tests that need Linux namespaces or `prlimit` are *skipped* where unavailable, never faked.

### Defects found in v5 (all reproduced first, all fixed, all pinned)

| # | Sev. | Finding | Reproduction (v5) | Fix |
|---|---|---|---|---|
| P1 | High | Redaction missed JSON/YAML `"password": "…"`, `Authorization: Bearer …`, `sk-…`/`sk-ant-…`, Slack webhooks, `glpat-`, Azure keys, quoted values with spaces | `redactSecrets` returned the input unchanged | New patterns; ALL-CAPS identifiers (`ENOENT`) deliberately not treated as secrets |
| P2 | Med | Secret-path rules case-sensitive; missed `*.tfvars`, `.pgpass`, `.docker/config.json`, `.vault-token`, `*.ppk`, `*.p8`, `firebase-adminsdk*`, `.envrc` | `isSecretPath("Id_Rsa") === false` | Case-insensitive, extended list |
| P3 | High | A push approval was not bound to what was previewed: a commit made after the preview was pushed too | local bare remote received the unreviewed commit | Approval bound to branch tip; executor re-checks |
| P4 | High | An approved patch was re-read from disk after the prompt: swapping the file applied different code | `pwned.txt` created in the developer's tree | Approval bound to patch sha256; executor re-checks |
| P5 | Med | Sandbox wrote nested `.git/…`; no notion of protected files (CI, hooks, manifests) | PoC wrote `sub/.git/config`, `.husky/…`, workflows silently | `.git` at any depth + `.aether` refused; protected files flagged and escalate the apply approval to high risk |
| P6 | High | Git subprocesses (hooks) inherited every API key | hook printed `NEBIUS_API_KEY`, `AWS_SECRET_ACCESS_KEY` | Scrubbed git env (`AETHER_GIT_ENV_PASSTHROUGH` to opt in) |
| P7 | High | `GitExec` accepted **any** non-empty string as an approval | forged token pushed to a remote | Approvals are consumed capabilities: kind, binding, single-use, expiry |
| P8 | High | `aether_drift {fix:true}` / `aether_exorcise {online:true}` wrote/used the network with no runtime gate (only steering prose); legacy tools had no schema | called directly | Declared permissions; runtime `pending_approval`; strict schemas |
| P9 | Med | `npm test`/`npm run build` ran unapproved even with no OS jail (repo code with the user's privileges) | disclosed in v4/v5 notes | Needs jail, pre-authorization, or an approval bound to the argv |
| P10 | High | `--include-working-changes` copied an **untracked symlink's target** into the sandbox (host files readable by the agent and model) | `HOST-PRIVATE-DATA` readable in the sandbox | lstat; symlinks never followed |
| P11 | Med | Command policy denied `--import x` but not `--import=x` (also `--require=`, `--eval=`, `-pe`) | classifier returned allow/approve | Pattern covers the `=` forms |
| P12 | High | Redaction happened only inside the OpenAI-compatible provider; any other provider received raw prompts | scripted provider saw the secret | Single choke point in `tryComplete` |
| P13 | Med | The run's request and plan goal were stored unredacted: a secret pasted into the request showed in the report and the dashboard API | found by the canary test | Redacted request used everywhere in the run |
| P14 | Low | The argument validator used `k in properties`, so `__proto__`, `constructor`, `toString` passed as known arguments | `aether_drift {"__proto__":…}` accepted | Own-property check |

**Tested and found sound (not defects):** commit approvals were already bound to a hash of the staged diff; symlink/`..` containment in the sandbox
resolver; refusal of secret-class files on read/write/stage; the v5 jail's own attack/control pair.

### Verified capabilities (each has a test that fails without it)

- **Permissions.** Every MCP tool, agent tool and command class declares permissions (`src/engine/permissions.ts`); a test fails if a served tool is undeclared or an auto-approved tool is not read-only. The runtime decides; privileged commands and deployment can never be allowed; commit, push and destructive work cannot be pre-authorized by the operator; roles hold grants independent of their allowlists.
- **Approvals.** Mandatory action, target, reason, risk, consequences, preview; per-kind risk floor; bound to the exact action; single-use or counted; expiring; consumed by the executor (`git`, sandbox exec, patch apply, revert).
- **Sandbox.** Containment of reads and writes (symlinks, traversal, `.git`, `.aether`, secret files); command allowlist; no shell; scrubbed environment; timeout kills the process tree; output-flood kill; `core=0`, `nofile=4096`; install scripts never run; repository code unapproved only inside a verified jail; honest isolation report (a worktree is *not* an OS boundary).
- **Secrets.** Redaction at every sink and the provider choke point; canaries planted in source, `.env`, key files, environment and the request never appear in prompts, audit logs, reports, events, MCP responses or the HTTP API (the on-disk `.patch` is the one exception, below); `AETHER_PROVIDER_PRIVACY=local-only` makes any non-loopback endpoint unavailable.
- **Audit.** Hash-chained, tamper-detecting, 0600 files in a 0700 directory; records permission decisions (with actor), approvals, execution, files modified and verification outcome; canary-scanned.
- **Recovery.** `aether recover` (dead-owner sandboxes only, temp root only, other repos' and look-alike directories untouched, developer tree byte-identical, tested with `kill -9`); interrupted-run marking; `aether revert <run>` only when every touched file still has AETHER's content (all-or-nothing); apply refuses to overwrite uncommitted developer changes.

### New configuration (process-level only; a repository can never grant itself rights)

| Variable | Effect |
|---|---|
| `AETHER_PREAUTH=test,build,install,network,modify` | Operator pre-authorizes these permissions. `test`/`build` outside a jail means **you trust the repository's code**. Commit/push/destructive are not accepted here. |
| `AETHER_PROVIDER_PRIVACY=local-only` | Provider endpoint must be loopback, otherwise nothing is sent. |
| `AETHER_GIT_ENV_PASSTHROUGH=NAME,…` | Names to keep in git's environment. |

### Known limitations (v5.1)

1. **Not a container or VM.** The jail is user/mount/pid/net namespaces + dropped caps + rlimits. A kernel vulnerability defeats it. No memory or process-count limit (RLIMIT_AS breaks V8; RLIMIT_NPROC is per-UID).
2. **macOS and Windows: no OS jail; behaviour of the path rules there (8.3 names, alternate data streams, case folding) is untested.**
3. **Who presses approve.** Over MCP stdio the server cannot distinguish a human from the model calling `aether_approve`; the protection is the client's confirmation UI. The dashboard and CLI prompts are human channels.
4. **Prompt injection is mitigated, not solved.** The untrusted-data notice helps a model; the guarantees come from validation, confinement and approval. A model can still produce plausible, wrong or subtly malicious code that passes the project's tests.
5. **Redaction is pattern-based.** An unrecognised secret format inside source code is sent to the configured provider (use `local-only` for code that must not leave the machine). The saved `.patch` contains the developer's own source lines verbatim (mode 0600; served redacted).
6. **Install hardening covers npm/pnpm/yarn only.**
7. **Push race.** The branch tip is re-checked immediately before `git push`; a commit landing in that gap is not excluded. Your own git hooks and credential helpers run as you.
8. **Not tested:** `.aether/` content committed by a hostile repository (memory files could carry injected text into prompts: the content is redacted but not authenticated); resource exhaustion by a >1 MB MCP line (it is refused, but Node buffers it first); HTTP-server approval bypass beyond the token check and canary tests; concurrent multi-run races.
9. `aether revert` restores files only if their content digests match; it does not restore file modes.
