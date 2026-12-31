"""Open `claude --resume` in a pseudo terminal in argv[1], read what the picker
shows for a few seconds, print the visible text, then leave without picking.

Never answers a trust prompt: if one shows, it is printed and the script exits.
CLAUDE* and AMUX_* are stripped so the test Claude is not tied to this pane.
"""
import os
import pty
import re
import select
import signal
import sys
import time

cwd = sys.argv[1]
extra = sys.argv[2:]
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AMUX_"))}
env["COLUMNS"], env["LINES"] = "160", "50"
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe("claude", ["claude", "--resume", *extra], env)

import fcntl, struct, termios  # noqa: E401
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
buf = b""
end = time.time() + 12
while time.time() < end:
    r, _, _ = select.select([fd], [], [], 0.3)
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        # Answer the terminal's cursor-position query so the TUI keeps drawing.
        if b"\x1b[6n" in chunk:
            os.write(fd, b"\x1b[1;1R")
try:
    os.write(fd, b"\x1b")
    time.sleep(0.5)
    os.write(fd, b"\x03")
    time.sleep(0.5)
    os.write(fd, b"\x03")
except OSError:
    pass
time.sleep(1)
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass

text = buf.decode("utf-8", "replace")
text = re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", "\n", text)  # CSI -> line break
text = re.sub(r"\x1b[\]P^_].*?(\x07|\x1b\\)", "", text, flags=re.S)  # OSC/DCS
text = re.sub(r"\x1b.", "", text)
lines = []
for ln in text.splitlines():
    ln = ln.strip()
    if len(ln) >= 2 and ln not in lines:
        lines.append(ln)
print("\n".join(lines))
