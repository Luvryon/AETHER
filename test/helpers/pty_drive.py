"""Drive a command inside a real pseudo-terminal: wait for each expected prompt, then type the reply.
usage: pty_drive.py <cwd> <json: [[expect, reply|null], ...]> -- cmd args...
reply null = send Ctrl-D (EOF). Prints one JSON line: {"output": ..., "code": n, "timeout": bool}."""
import os, pty, sys, json, select, time

cwd, script = sys.argv[1], json.loads(sys.argv[2])
cmd = sys.argv[sys.argv.index("--") + 1:]
env = dict(os.environ, NEBIUS_API_KEY="", GIT_TERMINAL_PROMPT="0", NO_COLOR="1", FORCE_COLOR="0")
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe(cmd[0], cmd, env)
buf, full, i, deadline, timed_out = "", "", 0, time.time() + 40, False
while True:
    if time.time() > deadline:
        timed_out = True
        os.kill(pid, 9)
        break
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try:
            data = os.read(fd, 4096).decode("utf-8", "replace")
        except OSError:
            break
        if not data:
            break
        buf += data
        full += data
    if i < len(script) and script[i][0] in buf:
        expect, reply = script[i]
        time.sleep(0.15)
        os.write(fd, b"\x04" if reply is None else (reply + "\n").encode())
        buf, i = "", i + 1
_, status = os.waitpid(pid, 0)
code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else -1
print(json.dumps({"output": full, "code": code, "timeout": timed_out}))
