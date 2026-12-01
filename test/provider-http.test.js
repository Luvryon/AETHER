// The REAL OpenAI-compatible provider code (SDK + node-fetch transport) against a local HTTP server that misbehaves in every way a
// real endpoint can. Each case runs in a child process because the provider reads its endpoint, key and timeout from the environment at load time.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

const DIST = path.join(__dirname, "..", "dist");
const KEY = "neb-key-Zq81xKp0wRtLm9vB3nHc2dY7"; // deliberately NOT in any well-known token format
const CHILD = `
const { OpenAICompatProvider, tryComplete } = require(${JSON.stringify(path.join(DIST, "engine", "provider.js"))});
const t0 = Date.now();
tryComplete(new OpenAICompatProvider(), "system prompt", process.argv[1]).then((r) => { console.log("RESULT:" + JSON.stringify({ ...r, ms: Date.now() - t0 })); });`;

async function withServer(handler, fn) {
  const seen = []; const srv = http.createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ url: req.url, auth: req.headers.authorization, body: b }); handler(req, res, b); }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const port = srv.address().port;
  try { return await fn(port, seen); } finally { srv.closeAllConnections?.(); srv.close(); }
}
function ask(port, prompt, env = {}) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["-e", CHILD, prompt], { env: { PATH: process.env.PATH, NEBIUS_API_KEY: KEY, AETHER_BASE_URL: `http://127.0.0.1:${port}/v1/`, AETHER_TIMEOUT_MS: "1500", ...env } });
    let out = "", err = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
    c.on("close", () => { const m = out.match(/RESULT:(.*)/); resolve(m ? JSON.parse(m[1]) : { crashed: true, out, err }); });
  });
}
const ok = (content) => (req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] })); };

test("provider HTTP: success path strips <think>, sends the key only as a header, and redacts secrets from the prompt body", async () => {
  await withServer(ok("<think>hidden reasoning</think>The answer."), async (port, seen) => {
    const r = await ask(port, `please fix this token ghp_${"a".repeat(36)} and password=hunter2hunter2`);
    assert.equal(r.text, "The answer."); assert.equal(r.error, undefined);
    assert.equal(seen.length, 1); assert.match(seen[0].url, /chat\/completions/); assert.equal(seen[0].auth, `Bearer ${KEY}`);
    assert.ok(!seen[0].body.includes("ghp_aaaa") && !seen[0].body.includes("hunter2hunter2"), "secrets must be redacted before leaving the process"); assert.ok(!seen[0].body.includes(KEY), "the API key must never be in the body");
  });
});

test("provider HTTP: 500, 429, malformed JSON, empty choices and a dropped connection all degrade to {text:null} without crashing", async () => {
  const cases = {
    "500": (q, s) => { s.statusCode = 500; s.end("boom"); },
    "429": (q, s) => { s.statusCode = 429; s.setHeader("retry-after", "1"); s.end(JSON.stringify({ error: { message: "rate limited" } })); },
    "garbage": (q, s) => { s.setHeader("content-type", "application/json"); s.end("{not json at all"); },
    "html": (q, s) => { s.setHeader("content-type", "text/html"); s.end("<html>captive portal</html>"); },
    "empty": (q, s) => { s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ choices: [] })); },
    "dropped": (q, s) => { s.socket.destroy(); },
  };
  for (const [name, h] of Object.entries(cases)) {
    await withServer(h, async (port, seen) => {
      const r = await ask(port, "hello");
      assert.ok(!r.crashed, `${name} crashed the process: ${r.err}`); assert.equal(r.text, null, name);
      if (name !== "empty") assert.ok(r.error, `${name} must report why`); assert.equal(seen.length, 1, `${name}: no retries storm (maxRetries is 0)`);
    });
  }
});

test("provider HTTP: an error body that echoes the API key never reaches the reported error (even in an unknown key format)", async () => {
  await withServer((q, s) => { s.statusCode = 401; s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ error: { message: `Invalid API key: ${KEY}` } })); }, async (port) => {
    const r = await ask(port, "hello"); assert.equal(r.text, null); assert.ok(r.error, "must report");
    assert.ok(!r.error.includes(KEY), `the key leaked into the error: ${r.error}`);
  });
});

test("provider HTTP: a server that never answers is cut off by the timeout, quickly", async () => {
  await withServer(() => { /* hang */ }, async (port) => {
    const r = await ask(port, "hello", { AETHER_TIMEOUT_MS: "600" }); assert.equal(r.text, null); assert.ok(r.error); assert.ok(r.ms < 5000, `took ${r.ms}ms`);
  });
});

test("provider HTTP: refused connection and a non-local http endpoint degrade; the non-local one is never contacted", async () => {
  const closed = await new Promise((r) => { const s = http.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const a = await ask(closed, "hello"); assert.equal(a.text, null); assert.ok(a.error);
  const b = await ask(1, "hello", { AETHER_BASE_URL: "http://example.com/v1/" }); assert.equal(b.text, null); assert.match(b.error, /must be https/);
  const c = await ask(1, "hello", { AETHER_BASE_URL: "not a url" }); assert.equal(c.text, null); assert.match(c.error, /not a valid URL/);
});

test("provider HTTP: with no key configured nothing is sent at all", async () => {
  await withServer(ok("x"), async (port, seen) => { const r = await ask(port, "hello", { NEBIUS_API_KEY: "" }); assert.deepEqual({ text: r.text, error: r.error }, { text: null, error: undefined }); assert.equal(seen.length, 0); });
});
