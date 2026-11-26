// Secret redaction applied to everything that leaves the machine for a model. Pure: Node + browser.

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
// No leading \b: a distinctive prefix is a secret even when glued to other characters (found by property-based testing).
const TOKENS = /(?:sk_(?:live|test)_[A-Za-z0-9]{10,}|rk_live_[A-Za-z0-9]{10,}|pk_live_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})/g;
const ASSIGNMENT = /(\b[A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|ACCESS[_-]?KEY)[A-Za-z0-9_.-]*\s*[:=]\s*['"]?)([^\s'",;#]{6,})/gi;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/]+:)([^\s@\/]+)(@)/gi;

export const REDACTED = "[REDACTED]";

export function redactSecrets(text: string): string {
  return text
    .replace(PRIVATE_KEY, REDACTED)
    .replace(TOKENS, REDACTED)
    .replace(URL_CREDENTIALS, `$1${REDACTED}$3`)
    .replace(ASSIGNMENT, `$1${REDACTED}`);
}

export const containsSecret = (text: string): boolean => redactSecrets(text) !== text;
