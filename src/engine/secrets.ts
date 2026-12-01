// Secret-class paths and URL credential stripping. Pure.
const SAFE_ENV = /(^|\/)\.env\.(example|sample|template|dist|defaults)$/i;
const RULES: [RegExp, string][] = [
  [/(^|\/)\.env(\.[^/]+)?$/i, "environment file"],
  [/(^|\/)\.(dev\.vars|envrc)$/i, "environment file"],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx|gpg|ppk|p8|asc)$/i, "key or certificate material"],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, "SSH private key"],
  [/(^|\/)\.(npmrc|yarnrc|netrc|pypirc|dockercfg|git-credentials|pgpass|my\.cnf|vault-token|s3cfg|boto|htpasswd)$/i, "credential store"],
  [/(^|\/)\.docker\/config\.json$/i, "container registry credentials"],
  [/(^|\/)credentials(\.[a-z]+)?$/i, "credentials file"],
  [/(^|\/)(secrets?|service[-_]?account[^/]*|firebase-adminsdk[^/]*)\.(json|ya?ml|toml)$/i, "secrets file"],
  [/(^|\/)[^/]*\.(auto\.)?tfvars(\.json)?$/i, "terraform variables (often contain secrets)"],
  [/\.tfstate(\.backup)?$/i, "terraform state (contains secrets)"],
  [/(^|\/)\.(aws|ssh|gnupg|kube|azure|config\/gcloud)\//i, "credential directory"],
  [/(^|\/)(wp-config\.php)$/i, "credential file"],
];
export function secretPathReason(rel: string): string | null {
  const p = rel.replace(/\\/g, "/");
  if (SAFE_ENV.test(p)) return null;
  for (const [re, why] of RULES) if (re.test(p)) return why;
  return null;
}
export const isSecretPath = (rel: string): boolean => secretPathReason(rel) !== null;

/** Removes credentials from a remote URL so it can be shown, logged and sent to a model. */
export function stripUrlCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^\/@\s]+)@/i, (m, scheme: string, userinfo: string) =>
    /^https?:\/\/$/i.test(scheme) || userinfo.includes(":") ? scheme : m);
}
export const hasUrlCredentials = (url: string): boolean => stripUrlCredentials(url) !== url;
