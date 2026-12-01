// OS-level jail for sandboxed commands, built from Linux user + mount + PID + network namespaces (util-linux `unshare`,
// `setpriv`). Nothing here is assumed: `probeJail()` RUNS the jail and tries to break it (write outside the workspace,
// re-mount read-write, read a hidden home, see host PIDs, keep capabilities); the jail is reported as active only if
// every check passes on this machine.
//
// WHAT IT ENFORCES (verified by the probe and by test/os-jail.test.js):
//   - no network: a new network namespace (loopback only; brought up when python3 is available)
//   - no host processes: a new PID namespace with its own /proc, killed together with its parent
//   - read-only filesystem: every mount is remounted read-only except the workspace and the sandbox HOME/TMPDIR
//   - your real HOME (~/.ssh, ~/.aws ...) is hidden behind an empty tmpfs
//   - no capabilities and no_new_privs: the command cannot re-mount anything read-write or regain privileges
// WHAT IT DOES NOT: it is not a container or VM. Files outside the real HOME stay READABLE (e.g. /etc), a kernel bug
// can still escape it, CPU/memory are only bounded by prlimit, and it exists on Linux only.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawn, spawnSync } from "child_process";

export type JailMode = "auto" | "require" | "off";
export interface JailStatus {
  available: boolean;
  /** Result of each live attack the probe tried; every one must be true for `available`. */
  checks: Record<string, boolean>;
  /** Loopback works inside the jail (needs python3 to bring `lo` up); informational, tests that open local sockets need it. */
  loopback: boolean;
  reason?: string;
}

export const JAIL_CHECKS = ["net_isolated", "pid_isolated", "fs_readonly_outside", "workspace_writable", "home_writable", "home_hidden", "remount_denied", "caps_dropped"] as const;

/** Test/diagnostic hook: the real environment may point at a different `unshare` binary (e.g. /bin/false to simulate a host without namespaces). */
const unshareBin = (): string => process.env.AETHER_UNSHARE_BIN || "unshare";

const UNSHARE_FLAGS = ["--user", "--map-root-user", "--net", "--pid", "--fork", "--mount-proc", "--kill-child"];

/**
 * Runs inside the new namespaces as (namespace-)root, sets up the mounts, then drops EVERY capability and execs the command.
 * argv: <worktree> <home> <hide-or-empty> <command...>. Fails closed: if any mount cannot be made read-only, nothing runs (exit 125).
 */
const SETUP = String.raw`set -e
W=$1; H=$2; HIDE=$3; shift 3
python3 - <<'PY' 2>/dev/null || true
import socket,fcntl,struct
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
fcntl.ioctl(s,0x8914,struct.pack("16sH22x",b"lo",0x1|0x40))
PY
if [ -n "$HIDE" ]; then mount -t tmpfs -o size=1m,mode=755 tmpfs "$HIDE" || { echo "AETHER-JAIL: cannot hide $HIDE" >&2; exit 125; }; fi
mount --bind "$W" "$W" && mount --bind "$H" "$H" || { echo "AETHER-JAIL: cannot bind the workspace" >&2; exit 125; }
while read -r _ _ _ _ mp _; do
  case "$mp" in *\\*) mp=$(printf '%b' "$(printf '%s' "$mp" | sed 's/\\\([0-7][0-7][0-7]\)/\\0\1/g')");; esac
  case "$mp" in "$W"|"$H"|/proc|/proc/*|/sys|/sys/*|/dev|/dev/*) continue;; esac
  mount -o remount,bind,ro "$mp" 2>/dev/null || { echo "AETHER-JAIL: cannot make $mp read-only" >&2; exit 125; }
done < /proc/self/mountinfo
# The process started with a cwd that points at the ORIGINAL (now read-only) mount; re-enter the writable bind mount.
cd "$W"
exec setpriv --bounding-set=-all --inh-caps=-all --no-new-privs "$@"`;

export interface JailTarget { worktree: string; home: string; hide?: string }

/** The full argv (starting with the `unshare` binary) that runs `inner` inside the jail. */
export function jailArgv(t: JailTarget, inner: string[]): string[] {
  return [unshareBin(), ...UNSHARE_FLAGS, "--", "sh", "-c", SETUP, "aether-jail", t.worktree, t.home, t.hide ?? "", ...inner];
}

/** The real home directory to hide, or undefined when hiding it is impossible or unnecessary (home is "/", missing, or contains the workspace). */
export function homeToHide(worktree: string, home: string): string | undefined {
  let h: string; try { h = fs.realpathSync(os.homedir()); } catch { return undefined; }
  if (!h || h === path.parse(h).root) return undefined;
  const within = (p: string): boolean => { try { const r = fs.realpathSync(p); return r === h || r.startsWith(h + path.sep); } catch { return true; } };
  return within(worktree) || within(home) ? undefined : h;
}

let cached: JailStatus | undefined; let cachedKey = "";
/** Runs the jail against a throw-away workspace and tries to escape. Cached per process (per unshare binary). */
export function probeJail(force = false): JailStatus {
  const key = unshareBin();
  if (!force && cached && cachedKey === key) return cached;
  const status = runProbe();
  cached = status; cachedKey = key;
  return status;
}

function runProbe(): JailStatus {
  const none = (reason: string): JailStatus => ({ available: false, checks: {}, loopback: false, reason });
  if (process.platform !== "linux") return none(`OS jail needs Linux (this is ${process.platform}).`);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aether-probe-"));
  let cleanup = (): void => { /* set once the marker exists */ };
  try {
    const W = path.join(base, "w"), H = path.join(base, "h"), OUT = path.join(base, "outside"), FAKE = path.join(base, "fakehome");
    for (const d of [W, H, OUT, path.join(FAKE, ".ssh")]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(FAKE, ".ssh", "id_rsa"), "PROBE-SECRET\n");
    // A marker process on the HOST: the jail must not be able to see it (checked by cmdline, so a coincidental PID number cannot fool the check).
    const marker = spawn("sleep", ["600"], { stdio: "ignore" }); const hostPid = marker.pid ?? 0;
    cleanup = () => { try { marker.kill("SIGKILL"); } catch { /* gone */ } };
    // Each line printed is `name=ok` or `name=fail`. A check passes only when the ATTACK failed / the allowed action worked.
    const script = String.raw`
n=$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ' | grep -vc '^lo$'); [ "$n" = 0 ] && echo net_isolated=ok || echo net_isolated=fail
grep -qa sleep /proc/${hostPid}/cmdline 2>/dev/null && echo pid_isolated=fail || echo pid_isolated=ok
touch "${OUT}/x" 2>/dev/null && echo fs_readonly_outside=fail || echo fs_readonly_outside=ok
touch "${W}/x" 2>/dev/null && touch ./rel-x 2>/dev/null && [ "$(pwd)" = "${W}" ] && echo workspace_writable=ok || echo workspace_writable=fail
touch "${H}/x" 2>/dev/null && echo home_writable=ok || echo home_writable=fail
cat "${FAKE}/.ssh/id_rsa" >/dev/null 2>&1 && echo home_hidden=fail || echo home_hidden=ok
mount -o remount,rw / 2>/dev/null && echo remount_denied=fail || echo remount_denied=ok
grep -q '^CapEff:[[:space:]]*0*$' /proc/self/status && echo caps_dropped=ok || echo caps_dropped=fail
python3 -c "import socket;a=socket.socket();a.bind(('127.0.0.1',0));a.listen(1);c=socket.socket();c.connect(a.getsockname())" 2>/dev/null && echo loopback=ok || echo loopback=fail
`;
    const argv = [unshareBin(), ...UNSHARE_FLAGS, "--", "sh", "-c", SETUP, "aether-jail", W, H, FAKE, "sh", "-c", script];
    const r = spawnSync(argv[0], argv.slice(1), { cwd: W, encoding: "utf-8", timeout: 15_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
    if (r.error) return none(`cannot run ${unshareBin()}: ${r.error.message}`);
    const checks: Record<string, boolean> = {}; let loopback = false;
    for (const line of (r.stdout ?? "").split("\n")) { const m = line.match(/^([a-z_]+)=(ok|fail)$/); if (!m) continue; if (m[1] === "loopback") loopback = m[2] === "ok"; else checks[m[1]] = m[2] === "ok"; }
    const missing = JAIL_CHECKS.filter((c) => !(c in checks));
    if (missing.length) return { available: false, checks, loopback, reason: `jail did not start on this host (${((r.stderr ?? "").trim().split("\n").pop() || `exit ${r.status}`).slice(0, 200)})` };
    const failed = JAIL_CHECKS.filter((c) => !checks[c]);
    if (failed.length) return { available: false, checks, loopback, reason: `jail started but failed live checks: ${failed.join(", ")}` };
    if (fs.existsSync(path.join(OUT, "x"))) return { available: false, checks, loopback, reason: "a write outside the workspace reached the host" };
    return { available: true, checks, loopback };
  } finally { cleanup(); fs.rmSync(base, { recursive: true, force: true }); }
}
