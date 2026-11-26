// All page copy lives here so it can be linted (npm run copy:lint) against the Taste Skill copy rules:
// the h1 names the category, one hard fact on the first screen, headings carry a noun, buttons are a verb plus an object.
// Keep this file to erasable TypeScript only: scripts/copy-md.mjs imports it with Node's type stripping.

export const hero = {
  h1: "CLI toolkit for lost context and dead code",
  lede: "AETHER freezes where you stopped, finds functions and packages nobody uses, explains cryptic errors and blocks empty commit messages. It runs offline; an AI key is optional.",
  primary: { label: "Install the CLI", to: "start" },
  secondary: { label: "Open the full terminal", to: "/terminal" },
  proof: ["7 commands in one CLI", "Works without an API key", "Secret values never leave your machine"],
};

export const commands = {
  h2: "Seven commands",
  sub: "Each one removes a chore developers keep postponing. Type your intent in plain English, or call a command by name.",
  rows: [
    { name: "coffin", also: "and resurrect", body: "Saves your branch, the file and line you last edited, and a git stash. Resurrect shows where you stopped and reopens those files." },
    { name: "sweep", also: "dead code", body: "Lists functions, classes and files that nothing references, with file and line, and says how sure it is." },
    { name: "exorcise", also: "zombie packages", body: "Finds deprecated packages in package.json and requirements.txt, shows every import, and with an API key rewrites the code and its test." },
    { name: "whisper", also: "error translator", body: "Turns an error into a cause and a fix. It knows 25 PHP, JavaScript, Python, git and npm errors without a network." },
    { name: "oath", also: "commit judge", body: "Blocks messages like “fix bug” as a git hook and offers three specific ones. It judges meaning, not keywords." },
    { name: "drift", also: "config drift", body: "Compares every .env file with the variables your code reads, and writes a .env.example with secrets blanked." },
    { name: "ask", also: "plain English", body: "Say what you want and AETHER picks the command, with or without an AI key." },
  ],
};

export const offline = {
  h2: "Offline first, AI optional",
  sub: "Every command has a local engine. The AI layer only improves the answer, and any failure falls back to the local result.",
  without: {
    title: "Without an API key",
    items: ["coffin writes a summary from your changed files and edit lines", "sweep, exorcise and drift are fully local analysis", "whisper and oath use a built-in error list and diff-aware suggestions", "ask routes with a weighted keyword router"],
  },
  with: {
    title: "With an API key",
    items: ["coffin explains what you were trying to do", "exorcise --rewrite migrates code off dead packages and drafts tests", "sweep --ai double-checks for dynamic or framework usage", "drift --ai describes each variable and sends names only"],
  },
};

export const statement = {
  // one array per sentence; no full stops at the end of a sentence
  lines: [
    [{ w: "Resurrect" }, { w: "your" }, { w: "context", strong: true }],
    [{ w: "Bury" }, { w: "the" }, { w: "dead", strong: true }, { w: "code", strong: true }],
    [{ w: "Exorcise" }, { w: "stale" }, { w: "packages" }],
    [{ w: "Judge" }, { w: "every" }, { w: "commit", strong: true }],
  ] as { w: string; strong?: boolean }[][],
  fact: "Over 40 automated tests, including property-based tests, check every command.",
};

export const kiro = {
  h2: "Built with Kiro",
  sub: "Specs, steering files, hooks and an MCP config live in the repository, and Kiro can call AETHER as a tool.",
  tree: [
    [".kiro/", ""],
    ["├─ steering/", "product, tech rules, style, session"],
    ["├─ specs/aether-cli/", "requirements, design, tasks"],
    ["├─ settings/mcp.json", "AETHER as an MCP server"],
    ["├─ hooks/", "type-check on save, seal the coffin"],
    ["└─ skills/", "design and security-audit skills"],
  ],
  points: [
    { title: "MCP server", body: "aether mcp gives Kiro seven tools, confined to your workspace." },
    { title: "Property-based tests", body: "Random input has already found two real bugs in the engines." },
    { title: "Security review", body: "Six findings were reproduced, fixed and locked in by regression tests." },
    { title: "One engine", body: "The CLI, the MCP server and this site run the same code." },
  ],
};

export const start = {
  h2: "Quick start",
  sub: "Needs Node 18 or newer. No API key is needed to try every command.",
  code: [
    ["# install", ""],
    ["git clone https://github.com/YOUR-USERNAME/AETHER.git && cd AETHER", ""],
    ["npm install && npm run build && npm link", ""],
    ["", ""],
    ["# optional: turn on the AI layer", ""],
    ["cp .env.example .env   # then add NEBIUS_API_KEY", ""],
    ["", ""],
    ["# try it", ""],
    ['aether "save my work, I was fixing the reset token"', ""],
    ["aether resurrect --open", ""],
    ["aether sweep && aether drift && aether exorcise", ""],
    ["aether oath --install-hook", ""],
  ],
  copy: "Copy the commands",
};

export const footer = {
  line: "AETHER · MIT license · built for Kiroween 2026",
  security: "Security review",
};

export const terminalPage = {
  h1: "Terminal in your browser",
  lede: "A real shell over a small shop project. Every aether command runs the same engines as the CLI, and nothing leaves this page.",
  chips: [["Save my work", "coffin"], ["Wake it up", "resurrect"], ["Find dead code", "sweep"], ["Find zombie packages", "exorcise"], ["Translate an error", "whisper"], ["Judge a commit", "oath"], ["Compare env files", "drift"]] as [string, string][],
  tips: [
    { title: "Make a mess, then freeze it", body: 'Run echo "// wip" >> src/tax.ts, then aether coffin "fixing tax" and aether resurrect.' },
    { title: "Meet the oath hook", body: 'Run git add . then git commit -m "fix bug". The hook refuses and offers three better messages.' },
    { title: "Or just ask", body: 'Try aether "any zombie dependencies?". Arrow up recalls history, Tab completes, reset restores the project.' },
  ],
};

export const playgroundPage = {
  h1: "Playground for your own input",
  lede: "Paste an error, a commit message, your .env files or your code. The same engines as the CLI answer in your browser, and nothing is uploaded.",
};
