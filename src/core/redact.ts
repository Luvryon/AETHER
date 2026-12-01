// Secret redaction applied to everything that leaves the machine for a model. Pure: Node + browser.

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
// No leading \b: a distinctive prefix is a secret even when glued to other characters (found by property-based testing).
const TOKENS = /(?:sk_(?:live|test)_[A-Za-z0-9]{10,}|rk_live_[A-Za-z0-9]{10,}|pk_live_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|sk-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|dop_v1_[a-f0-9]{40,}|hooks\.slack\.com\/services\/[A-Za-z0-9\/]{20,}|AccountKey=[A-Za-z0-9+\/=]{30,}|SharedAccessKey=[A-Za-z0-9+\/=]{30,})/g;
// `Authorization: Bearer abc` / `Basic abc` / `Token abc` in logs, error bodies and curl output.
const AUTH_HEADER = /\b((?:Proxy-)?Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token|Digest)\s+)[A-Za-z0-9._~+\/=-]{8,}/gi;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+\/-]{20,}=*/g;
const KEYWORDS = "(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|ACCESS[_-]?KEY)";
// JSON / YAML / INI / env assignments whose VALUE is quoted: the key may itself be quoted ("password": "…") and the value may contain spaces.
const QUOTED_ASSIGNMENT = new RegExp(`(["']?\\b[A-Za-z0-9_.-]*${KEYWORDS}[A-Za-z0-9_.-]*["']?\\s*[:=]\\s*)(["'])((?:(?!\\2)[^\\r\\n]){6,}?)\\2`, "gi");
const ASSIGNMENT = /(\b[A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|ACCESS[_-]?KEY)[A-Za-z0-9_.-]*\s*[:=]\s*['"]?)([^\s'",;#]{6,})/gi;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+:)([^\s@\/]+)(@)/gi;

// A bare ALL-CAPS identifier (ENOENT, ALLOWED, BLOCKED, the marker itself) is a status or enum, not a credential.
const IDENTIFIER_VALUE = /^(?:\[REDACTED\]|[A-Z][A-Z_]{2,})$/;

export const REDACTED = "[REDACTED]";

/** Environment variables whose VALUE is a live credential (name-based; the value format is unknown, so patterns cannot catch it). */
const SECRET_ENV_NAME = /(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)$/i;
/** Values of the credentials configured in THIS process (>= 12 chars, so ordinary words are never mistaken for keys). Longest first. */
function liveSecrets(): string[] {
  // `globalThis` access (not the Node `process` global) so this pure module also type-checks and runs in the browser bundle, where there is no process.
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (!env) return [];
  const out = new Set<string>();
  for (const [k, v] of Object.entries(env)) if (v && v.length >= 12 && SECRET_ENV_NAME.test(k)) out.add(v);
  return [...out].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string): string {
  // The exact value of any configured credential is removed wherever it appears (e.g. an API error that echoes the key), in any format.
  for (const v of liveSecrets()) if (text.includes(v)) text = text.split(v).join(REDACTED);
  return text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(TOKENS, REDACTED)
    .replace(AUTH_HEADER, `$1${REDACTED}`)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(URL_CREDENTIALS, `$1${REDACTED}$3`)
    .replace(QUOTED_ASSIGNMENT, (m, k: string, q: string, v: string) => (IDENTIFIER_VALUE.test(v) ? m : `${k}${q}${REDACTED}${q}`))
    .replace(ASSIGNMENT, `$1${REDACTED}`);
}

export const containsSecret = (text: string): boolean => redactSecrets(text) !== text;

/** Where secret-looking values are, WITHOUT the values: rule name and 1-based line. For scanners and reports that must never echo a secret. */
export function findSecrets(text: string, max = 50): { line: number; rule: string }[] {
  const out: { line: number; rule: string }[] = [];
  const rules: [string, RegExp][] = [["private-key", PRIVATE_KEY], ["vendor-token", TOKENS], ["auth-header", AUTH_HEADER], ["bearer-token", BEARER], ["url-credentials", URL_CREDENTIALS], ["quoted-assignment", QUOTED_ASSIGNMENT], ["assignment", ASSIGNMENT]];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && out.length < max; i++) {
    for (const [rule, re] of rules) { re.lastIndex = 0; if (re.test(lines[i])) { out.push({ line: i + 1, rule }); break; } }
  }
  return out;
}
