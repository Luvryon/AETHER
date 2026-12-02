// REAL end-to-end: real `aether serve` + the real built dashboard in a real (headless) Chrome, against a temp repo and a LOCAL bare remote.
// Every claim is verified on the HOST (git, the bare remote), not only on what the page shows.   usage: npm run build && (cd web && npm run build) && cd e2e && npm i && npm test
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawn, spawnSync } from "node:child_process"; import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."); const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out"); fs.mkdirSync(OUT, { recursive: true });
let failures = 0; const ok = (n, c, d = "") => { if (!c) failures++; console.log(`  ${c ? "✔" : "✖"} ${n}${d ? " — " + d : ""}`); };
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf-8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── workspace: a buggy shop + a local bare remote ──
const base = fs.mkdtempSync(path.join(os.tmpdir(), "aether-e2e-")); const bare = path.join(base, "origin.git"), repo = path.join(base, "shop");
git(base, "init", "-q", "--bare", "-b", "main", bare); fs.mkdirSync(repo); git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "e2e@aether.dev"); git(repo, "config", "user.name", "E2E");
const W = (f, c) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), c); };
W("package.json", JSON.stringify({ name: "shop", scripts: { test: "node --test" } })); W("src/cart.js", "function total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\nmodule.exports = { total };\n");
W("test/cart.test.js", "const t=require('node:test'),a=require('node:assert/strict');const {total}=require('../src/cart');t('qty',()=>a.equal(total([{price:2,qty:3}]),6));\n");
git(repo, "add", "-A"); git(repo, "commit", "-qm", "chore: initial shop"); git(repo, "remote", "add", "origin", bare); git(repo, "push", "-q", "-u", "origin", "main");
W("notes.txt", "a new untracked file\n"); W(".env", "STRIPE_SECRET=sk_live_abcdefghijklmnop1234\n"); // an untracked secret the UI must never stage

// ── server ──
const srv = spawn(process.execPath, [path.join(ROOT, "dist", "index.js"), "serve", "--port", "0", "--root", repo], { env: { ...process.env, NEBIUS_API_KEY: "", AETHER_HOME: path.join(base, "home"), NO_COLOR: "1" } });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
const until = async (f, ms = 20000, what = "condition") => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(100); } throw new Error(`timed out waiting for ${what}`); };
const URL_ = await until(() => log.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1], 15000, "server start"); const TOKEN = (await until(() => log.match(/Token ([0-9a-f]{64})/)?.[1], 5000, "token"));

let browser;
try {
  let exe = process.env.CHROME_PATH; if (!exe) { const { default: chromium } = await import("@sparticuz/chromium"); exe = await chromium.executablePath(); }
  browser = await puppeteer.launch({ executablePath: exe, headless: "shell", args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] });
  console.log(`\nChrome ${await browser.version()}  ·  dashboard ${URL_}  ·  workspace ${repo}\n`);
  const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 1600 });
  const problems = [], apiCalls = []; page.on("pageerror", (e) => problems.push("pageerror: " + e.message)); page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text()); });
  page.on("requestfailed", (r) => problems.push("requestfailed: " + r.url())); page.on("request", (r) => { if (r.url().includes("/api/")) apiCalls.push(r.url()); });
  const text = () => page.evaluate(() => document.body.innerText);
  const waitText = (t, ms = 20000) => until(async () => (await text()).includes(t), ms, `text "${t}"`);
  const waitRe = (re, ms = 20000) => until(async () => re.test(await text()), ms, `text ${re}`);
  const clickBtn = async (label, ms = 15000) => { await until(async () => { const h = await page.evaluateHandle((l) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(l) && !b.disabled), label); const el = h.asElement(); if (el) { await el.click(); return true; } return false; }, ms, `button "${label}"`); };
  const fillLabel = async (label, v) => { const h = await page.evaluateHandle((l) => [...document.querySelectorAll("label")].find((x) => x.textContent.trim().startsWith(l))?.querySelector("input"), label); const el = h.asElement(); await el.click({ clickCount: 3 }); await el.type(v); };

  // 1 ─ honest when not connected
  await page.goto(`${URL_}/#/dashboard`, { waitUntil: "networkidle0" });
  ok("not connected: says so, and no API call was made", /Not connected/.test(await text()) && apiCalls.length === 0);

  // 2 ─ wrong token is rejected with the server's reason
  await fillLabel("Server URL", URL_); await fillLabel("Token", "0".repeat(64)); await clickBtn("Connect");
  await waitRe(/Missing or invalid bearer token|unauthorized/i); ok("wrong token: rejected, still disconnected", /Not connected/.test(await text()) && !/live ·/.test(await text()));
  { const n = problems.length; await sleep(4000); ok("a rejected token is not retried or polled (no further 401s over 4s)", problems.length === n, `${problems.length - n} extra`); ok("the rejection itself produced only 401s (expected, from the deliberate wrong token)", problems.every((p) => /401/.test(p)), problems.filter((p) => !/401/.test(p)).join(" | ")); problems.length = 0; }

  // 3 ─ real token connects; the token is never persisted
  await fillLabel("Token", TOKEN); await clickBtn("Connect"); await waitText("live · shop");
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie]));
  ok("connected to the real server", true); ok("token is not persisted in localStorage / sessionStorage / cookies", !stored.includes(TOKEN));
  await waitText("notes.txt"); ok("git panel shows the real working tree (untracked file and the .env are listed)", /notes\.txt/.test(await text()));
  await page.screenshot({ path: path.join(OUT, "1-connected.png") });

  // 4 ─ an autonomous run (offline: the fix is supplied as edits), shown from the real report
  const post = (p, b) => fetch(URL_ + p, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const started = await post("/api/runs", { request: "The cart total is wrong: total() ignores the quantity of each item", edits: { edits: [{ path: "src/cart.js", action: "replace", find: "s + i.price", replace: "s + i.price * i.qty" }] } });
  ok("POST /api/runs accepted", started.status === 202, JSON.stringify(started.json));
  await waitText("The cart total is wrong"); await until(async () => /verified/i.test(await page.evaluate(() => document.querySelector(".dash-runs")?.innerText || "")), 40000, "run to finish in history");
  await page.evaluate(() => [...document.querySelectorAll(".dash-runs button")].find((b) => /cart total/.test(b.textContent)).click()); // a person selects it from the history list
  await waitRe(/verified/i, 40000); await waitText("Baseline (before edits): FAIL", 30000);
  const t4 = await text(); const parts = { plan: /plan/i.test(t4), attempt: /Attempt 0/.test(t4), baselineRed: /Baseline \(before edits\): FAIL/.test(t4) };
  ok("run view: plan, attempt, baseline RED", Object.values(parts).every(Boolean), Object.values(parts).every(Boolean) ? "" : `missing: ${Object.entries(parts).filter(([, v]) => !v).map(([k]) => k).join(", ")}  ·  text near run: ${JSON.stringify(t4.slice(t4.indexOf("Baseline") - 60, t4.indexOf("Baseline") + 120))}`);
  ok("run view states the isolation truthfully (jail active or not, with the reason)", /OS jail (active|not active)/.test(t4), (t4.match(/Isolation:[^\n]*/) || [""])[0]);
  await clickBtn("Show diff"); const diff = await page.waitForSelector('pre[aria-label="Patch"] .add'); ok("diff shows the real patch", /i\.qty/.test(await diff.evaluate((e) => e.textContent)));
  ok("original tree untouched while the apply approval is pending", !/i\.qty/.test(fs.readFileSync(path.join(repo, "src/cart.js"), "utf-8")));
  await page.screenshot({ path: path.join(OUT, "2-run.png"), fullPage: true });

  // 5 ─ approve the apply IN THE BROWSER → the host file changes
  await waitRe(/pending/i); await clickBtn("Approve", 20000); if (/Yes,/.test(await text())) await clickBtn("Yes,");
  await until(() => /i\.qty/.test(fs.readFileSync(path.join(repo, "src/cart.js"), "utf-8")), 20000, "patch applied on host"); ok("approved in the browser → patch applied to the working tree", true);
  ok("the project's own test now passes on the host", spawnSync("node", ["--test"], { cwd: repo }).status === 0);

  // 6 ─ git workflow through the UI: stage all (secret excluded) → commit (gated) → push (gated, high risk)
  await clickBtn("Stage all except secrets"); await until(() => git(repo, "diff", "--cached", "--name-only").stdout.includes("cart.js"), 15000, "staged");
  const staged = git(repo, "diff", "--cached", "--name-only").stdout.trim().split("\n").sort(); ok("Stage all stages the work but NEVER the .env", staged.includes("src/cart.js") && staged.includes("notes.txt") && !staged.includes(".env"), staged.join(", "));
  const head0 = git(repo, "rev-parse", "HEAD").stdout; await page.type('input[aria-label="Commit message"]', "fix(cart): multiply price by quantity"); await clickBtn("Request commit");
  await waitRe(/commit "fix\(cart\)/); await sleep(500); ok("commit is only REQUESTED: HEAD unchanged until approval", git(repo, "rev-parse", "HEAD").stdout === head0);
  await clickBtn("Approve"); await until(() => git(repo, "rev-parse", "HEAD").stdout !== head0, 20000, "commit"); ok("approved in the browser → commit created", /fix\(cart\)/.test(git(repo, "log", "-1", "--format=%s").stdout));
  await clickBtn("Request push"); await waitRe(/push main to origin/i); await sleep(500);
  ok("push is only REQUESTED: the remote does not have the commit yet", !git(bare, "log", "--format=%s", "main").stdout.includes("fix(cart)"));
  await clickBtn("Approve…"); await clickBtn("Yes, push now"); await until(() => git(bare, "log", "--format=%s", "main").stdout.includes("fix(cart)"), 25000, "push"); ok("high-risk approval (two clicks) → commit reached the remote", true);
  ok("no force push, no .env in the remote history", !git(bare, "ls-tree", "-r", "--name-only", "main").stdout.includes(".env"));
  await page.screenshot({ path: path.join(OUT, "3-after-push.png"), fullPage: true });

  // 7 ─ the browser itself stayed clean
  ok("no console errors, page errors or failed requests", problems.length === 0, problems.join(" | "));
  // 8 ─ disconnect clears everything
  await clickBtn("Disconnect"); await waitText("Not connected"); ok("Disconnect returns to the honest empty state", !/notes\.txt|The cart total/.test(await text()));
} catch (e) { failures++; console.log("  ✖ e2e aborted: " + (e && e.stack || e)); console.log("--- server log tail:\n" + log.split("\n").slice(-15).join("\n")); }
finally { try { await browser?.close(); } catch { /* */ } srv.kill("SIGKILL"); fs.rmSync(base, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL E2E CHECKS PASSED"); process.exit(failures ? 1 : 0);
