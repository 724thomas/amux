"""Start an interactive `claude` (TUI) in argv[1] with the given arguments
(argv[2:], e.g. a first prompt), let it answer for up to 40 s, then quit it
with Ctrl+C twice. Prints only whether it answered, never the screen.
CLAUDE* and AMUX_* are stripped; a trust prompt is not answered.
"""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

cwd = sys.argv[1]
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AMUX_"))}
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe("claude", ["claude", *sys.argv[2:]], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
buf = b""
start = time.time()
quiet_since = None
while time.time() - start < 40:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        quiet_since = None
        if b"\x1b[6n" in chunk:
            os.write(fd, b"\x1b[1;1R")
    else:
        quiet_since = quiet_since or time.time()
        # Answered and then quiet for 4 s: done.
        if time.time() - start > 10 and time.time() - quiet_since > 4:
            break
trust = b"trust" in buf.lower()
for _ in range(2):
    try:
        os.write(fd, b"\x03")
    except OSError:
        pass
    time.sleep(0.7)
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
print(f"ran {time.time() - start:.0f}s, bytes={len(buf)}, trust_prompt_seen={trust}")
