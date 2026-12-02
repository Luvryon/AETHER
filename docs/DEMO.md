# Demo script (5 minutes)

Everything below runs against a throw-away repository and a **local bare remote**. Nothing touches your repos or a real remote.

## 0 · One command, everything verified (≈15 s)

```bash
npm install && npm run build
npm run demo            # add --live to let your configured model write the fix; --keep to inspect the temp repo
```

It prints 10 checks: the autonomous run (failing baseline → fix → tests → verified → approval → applied → report) and OATH (dry run → stops without approval → shipped to `feature/autopilot` → force-push is not an option).

## 1 · The story, by hand

```bash
aether context "cart total quantity"                       # understands the codebase (offline)
aether run "The cart total ignores quantity" --patch fix.json     # or without --patch, with NEBIUS_API_KEY
aether report <runId>                                       # facts: baseline RED → final green, findings, approvals, audit chain
aether apply <runId>                                        # YOU approve; before this your tree is untouched
aether oath ship --all --branch feature/autopilot --remote origin   # stops at the commit approval (exit 2) …
aether oath ship --all --branch feature/autopilot --remote origin --yes   # … and with your explicit yes: commit + push -u
```

## 2 · The dashboard

```bash
npm --prefix web ci && npm --prefix web run build && aether serve
# open the printed URL, paste the token → /#/dashboard
```

Start a run from the page; watch the plan and agent activity; approve or deny the apply (and any commit/push you requested) with the exact preview in front of you; click *Verify audit log*.

## 3 · Kiro (MCP)

Open the repo in Kiro; the `aether` server is pre-registered. Try: *"Stage my changes, propose a commit message, and show me the push preview."* The agent gets `pending_approval` previews and must wait for you (`.kiro/steering/git-safety.md`). Run the **Review before shipping** hook for the guided version.

## What to look at

| Claim | Where it is proven |
|---|---|
| Original tree never silently modified | `engine-run.test.js` (fingerprint before/after), `sandbox` tests |
| Bounded self-correction, regression check | `engine-run.test.js` ("repair is BOUNDED", "regression check") |
| Force/destructive Git never executes | `engine-core.test.js` policy tests + a property test; `oath-git.test.js` |
| Secrets never staged / sent to a model | `oath-git.test.js`, `engine-run.test.js` (fake provider inspects the wire) |
| Dashboard shows only real data | `web/src/pages/DashboardPage.test.tsx`, `interfaces.test.js` |
| Honest isolation | every report says whether the OS jail was active (`OS jail: active …` / `not active — <reason>`) and the demo checks the claim against the facts; `SECURITY.md` known limits |
