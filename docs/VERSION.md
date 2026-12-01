# Versioning

**AETHER's release version is 1.0.0.** The old `5.1.1-p8` / `4.0.0` numbers are obsolete — never reintroduce them.

Where the version lives (keep all in sync, then `npm run build`):

| File | What |
|---|---|
| `package.json` | `"version": "1.0.0"` |
| `src/index.ts` | `.version("1.0.0")` (Commander) |
| `src/commands/mcp.ts` | `const VERSION = "1.0.0"` (MCP serverInfo) |
| `src/server/index.ts` | `GET /health` response `version: "1.0.0"` |

Verify: `aether --version` → `1.0.0`.
