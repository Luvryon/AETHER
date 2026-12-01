// Policy is CODE, not prompt: every action an agent, the CLI, MCP or the dashboard can take is classified here.
// Default is deny. `deny` can never be overridden by an approval payload or by model output.
import * as path from "path";

export type PolicyClass = "auto" | "approve" | "deny";
export interface Decision { class: PolicyClass; reason: string }
const auto = (reason: string): Decision => ({ class: "auto", reason });
const approve = (reason: string): Decision => ({ class: "approve", reason });
const deny = (reason: string): Decision => ({ class: "deny", reason });

const READ_CMDS = new Set(["status", "diff", "log", "show", "rev-parse", "check-ref-format", "ls-files", "for-each-ref", "rev-list", "merge-base", "show-ref", "symbolic-ref", "cat-file", "describe", "name-rev", "ls-tree"]);
const DANGEROUS_READ_OPT = /^(--output|--ext-diff|--textconv|-O|--open-files|--exec|--upload-pack|--receive-pack|--git-dir|--work-tree|--no-index|--contents)/;
const REMOTE_NAME = /^[A-Za-z0-9._-]+$/;
const only = (opts: string[], allowed: Set<string>): string | null => opts.find((o) => !allowed.has(o)) ?? null;

/** Classifies a git argv (without the leading "git"). */
export function classifyGit(args: string[]): Decision {
  if (!Array.isArray(args) || !args.length || args.some((a) => typeof a !== "string" || a.includes("\0"))) return deny("malformed argv");
  const [sub, ...rest] = args;
  if (sub.startsWith("-")) return deny("global git options (-c, -C, --exec-path …) are not allowed");
  const preDash = rest.slice(0, rest.indexOf("--") === -1 ? rest.length : rest.indexOf("--"));
  const opts = preDash.filter((a) => a.startsWith("-"));
  const pos = preDash.filter((a) => !a.startsWith("-"));

  if (READ_CMDS.has(sub)) {
    const bad = rest.find((a) => DANGEROUS_READ_OPT.test(a));
    return bad ? deny(`option ${bad} can write files or run programs`) : auto("read-only");
  }
  switch (sub) {
    case "add": {
      const bad = only(opts, new Set(["-v", "--verbose"]));
      if (bad) return deny(`git add ${bad} is not allowed (force/all/update bypass the previewed file list)`);
      return rest.includes("--") ? auto("stage an explicit path list") : deny("git add requires an explicit `--` path list");
    }
    case "restore": {
      if (!opts.includes("--staged")) return deny("restore without --staged would discard work-tree changes");
      const bad = only(opts, new Set(["--staged", "-q", "--quiet"]));
      return bad ? deny(`restore ${bad} is not allowed`) : auto("unstage only; the work tree is untouched");
    }
    case "rm": {
      if (!opts.includes("--cached")) return deny("rm without --cached deletes files");
      return only(opts, new Set(["--cached", "-r", "-q", "--quiet"])) ? deny("rm option not allowed") : auto("index-only removal (unstage)");
    }
    case "switch": {
      const bad = only(opts, new Set(["-c", "--create", "-q", "--quiet"]));
      return bad ? deny(`switch ${bad} is not allowed (force/discard/merge/detach/orphan)`) : auto("switch never discards: git refuses to overwrite changes");
    }
    case "branch": {
      if (!opts.length && !pos.length) return auto("list branches");
      if (opts.every((o) => ["--show-current", "--list", "-a", "-r", "-v", "-vv", "--all", "--remotes"].includes(o) || o.startsWith("--format="))) return auto("list branches");
      if (!opts.length || opts.every((o) => o === "--no-track")) return pos.length ? auto("create a branch") : deny("branch name missing");
      return deny("branch delete/rename/force/upstream edits are not allowed");
    }
    case "remote": {
      if (!rest.length || (rest.length === 1 && rest[0] === "-v")) return auto("list remotes");
      if (rest[0] === "get-url" && rest.length === 2) return auto("read a remote URL");
      return deny("remote add/remove/set-url are not allowed");
    }
    case "config": return rest[0] === "--get" && rest.length === 2 ? auto("read one config key") : deny("config writes are not allowed");
    case "commit": {
      const allowed = new Set(["-F", "-", "-m", "--no-verify", "-q", "--quiet"]);
      const bad = opts.find((o) => !allowed.has(o));
      if (bad) return deny(`commit ${bad} is not allowed (--all/--amend/--allow-empty change what is committed)`);
      return approve(opts.includes("--no-verify") ? "commit that skips the commit-msg hook (explicit curse path)" : "creates a commit");
    }
    case "push": {
      const flagCluster = opts.find((o) => /^-[A-Za-z]+$/.test(o) && /[fd]/.test(o));
      if (flagCluster) return deny(`push ${flagCluster}: force/delete is never executed`);
      const bad = only(opts, new Set(["-u", "--set-upstream", "-n", "--dry-run", "--porcelain", "-v", "--verbose"]));
      if (bad) return deny(`push ${bad} is not allowed (force, mirror, delete, prune, tags, no-verify, custom receive-pack)`);
      if (pos.length < 1 || pos.length > 2) return deny("push needs <remote> [<branch>]");
      if (!REMOTE_NAME.test(pos[0])) return deny("push target must be a configured remote NAME, not a URL or path");
      if (pos[1] !== undefined && (pos[1].startsWith("+") || pos[1].includes(":") || !pos[1].length)) return deny("refspecs (+force, src:dst, delete) are not allowed");
      return approve("publishes commits to a remote");
    }
    case "fetch": {
      const bad = only(opts, new Set(["-q", "--quiet"]));
      if (bad || pos.length !== 1 || !REMOTE_NAME.test(pos[0])) return deny("fetch <remote-name> only");
      return approve("network read from a remote");
    }
    case "ls-remote": return pos.length === 1 && REMOTE_NAME.test(pos[0]) && !opts.length ? approve("network read from a remote") : deny("ls-remote <remote-name> only");
    case "apply": return approve("applies a patch to the work tree");
    case "reset": return deny("reset is never executed automatically");
    case "clean": return deny("clean is never executed automatically");
    case "checkout": return deny("checkout can discard work; use switch / restore --staged");
    default: return deny(`git ${sub} is not on the allowlist`);
  }
}

const DENY_BINS = new Set(["sh", "bash", "zsh", "dash", "fish", "csh", "ksh", "cmd", "cmd.exe", "powershell", "pwsh", "curl", "wget", "nc", "ncat", "ssh", "scp", "sftp", "rsync", "sudo", "su", "doas", "chmod", "chown", "rm", "rmdir", "mv", "dd", "mount", "eval", "env", "xargs", "bun", "deno"]);
const NPM_RUN = new Set(["test", "build", "lint", "typecheck", "check", "test:unit", "test:ci"]);
const NPM_BAD = /^(--prefix|--userconfig|--globalconfig|-g|--global|--registry|--ignore-scripts=false)/;

/** Classifies a command to be run INSIDE the sandbox worktree (argv, never a shell string). */
export function classifyCommand(argv: string[]): Decision {
  if (!Array.isArray(argv) || !argv.length || argv.some((a) => typeof a !== "string" || a.includes("\0"))) return deny("malformed argv");
  const [bin, ...rest] = argv;
  if (bin.includes("/") || bin.includes("\\")) return deny("commands must be bare program names, not paths");
  const name = bin.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  if (DENY_BINS.has(name)) return deny(`${name} is never allowed in the sandbox`);
  if (name === "git") return classifyGit(rest);
  if (["npm", "yarn", "pnpm"].includes(name)) {
    if (rest.some((a) => NPM_BAD.test(a))) return deny("npm option would leave the workspace or change the registry");
    if (rest[0] === "test" || rest[0] === "t") return auto("project test script");
    if (rest[0] === "run" && NPM_RUN.has(rest[1])) return auto(`project ${rest[1]} script`);
    if (name !== "npm" && NPM_RUN.has(rest[0])) return auto(`project ${rest[0]} script`);
    return approve(`${name} ${rest[0] ?? ""}: may use the network and run install scripts`);
  }
  if (name === "node") {
    if (rest.some((a) => /^(-e|--eval|-p|-pe|-ep|--print|-r|--require|--import|--loader|--experimental-loader|--env-file|--input-type|--inspect.*)(=.*)?$/.test(a))) return deny("node eval/require/loader flags are not allowed");
    return rest[0] === "--test" ? auto("node test runner") : approve("runs an arbitrary script");
  }
  if (name === "tsc") return rest.includes("--noEmit") ? auto("type-check") : approve("tsc without --noEmit writes files");
  if (name === "npx") return rest[0] === "--no-install" && rest[1] === "tsc" ? auto("local tsc") : approve("npx may download and run packages");
  if (name === "pytest") return auto("pytest");
  if (name === "python" || name === "python3") return rest[0] === "-m" && ["pytest", "unittest"].includes(rest[1]) ? auto("python tests") : approve("runs arbitrary Python");
  if (name === "go") return ["test", "build", "vet"].includes(rest[0]) ? auto(`go ${rest[0]}`) : approve("go command");
  if (name === "cargo") return ["test", "build", "check"].includes(rest[0]) ? auto(`cargo ${rest[0]}`) : approve("cargo command");
  return approve(`${name} is not on the allowlist`);
}

/** Path arguments that could leave the workspace. */
export function argEscapesRoot(arg: string): boolean {
  if (arg.startsWith("-") && !arg.includes("=")) return false;
  const v = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
  return path.isAbsolute(v) || v.split(/[\\/]+/).includes("..");
}
