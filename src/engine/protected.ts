// Protected files: paths whose change executes code automatically (hooks, CI, build, install) or alters what git trusts.
// A patch that touches one is NOT blocked, but applying it needs an approval that says so (high risk, files named).
// `.git` (any path component) and `.aether` are different: the sandbox refuses to read or write them at all.

const norm = (rel: string): string => rel.replace(/\\/g, "/").replace(/^\.\//, "");
/** True if any path component is `.git` (case-insensitive; trailing dots/spaces stripped, as Windows would). */
export function hasGitComponent(rel: string): boolean {
  return norm(rel).split("/").some((c) => c.replace(/[. ]+$/, "").toLowerCase() === ".git");
}
export function isAetherInternal(rel: string): boolean { return norm(rel).split("/")[0].toLowerCase() === ".aether"; }

const RULES: [RegExp, string][] = [
  [/(^|\/)\.github\/(workflows|actions)\//i, "CI workflow (runs on push)"],
  [/(^|\/)(\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|Jenkinsfile|bitbucket-pipelines\.yml)$/i, "CI pipeline (runs on push)"],
  [/(^|\/)\.circleci\//i, "CI pipeline (runs on push)"],
  [/(^|\/)\.(husky|githooks)\//i, "git hook (runs on commit/push)"],
  [/(^|\/)\.pre-commit-config\.ya?ml$/i, "git hook configuration"],
  [/(^|\/)\.git(attributes|modules)$/i, "git behaviour (filters, submodules)"],
  [/(^|\/)\.envrc$/i, "direnv script (runs when you enter the directory)"],
  [/(^|\/)\.(kiro|claude|cursor)\/(hooks|settings|mcp)/i, "agent hook or tool configuration"],
  [/(^|\/)\.vscode\/(tasks|launch|settings)\.json$/i, "editor task that can run commands"],
  [/(^|\/)package\.json$/i, "package manifest (scripts, dependencies)"],
  [/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|go\.sum)$/i, "dependency lockfile"],
  [/(^|\/)(requirements[^/]*\.txt|pyproject\.toml|setup\.py|setup\.cfg|Cargo\.toml|build\.rs|go\.mod|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json)$/i, "build or dependency manifest"],
  [/(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|Makefile|\.dockerignore)$/i, "container or build recipe"],
  [/(^|\/)\.(npmrc|yarnrc)(\.yml)?$/i, "package-manager configuration"],
];
export function protectedReason(rel: string): string | null {
  const p = norm(rel);
  if (hasGitComponent(p)) return "git metadata";
  if (isAetherInternal(p)) return "AETHER internal state";
  for (const [re, why] of RULES) if (re.test(p)) return why;
  return null;
}
export const protectedFiles = (paths: string[]): { path: string; why: string }[] => paths.flatMap((p) => { const why = protectedReason(p); return why ? [{ path: p, why }] : []; });
