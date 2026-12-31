"""When is an interactive claude ready for typing? Starts it in a pseudo
terminal in argv[1] with --session-id, and reports at what second candidate
marker strings first show up in its output (screen text itself is not
printed). Then types `/rename argv[2]` right after the first marker and
reports when the transcript records the title. Quits without answering any
dialog. CLAUDE* and AMUX_* are stripped.
"""
import fcntl
import glob
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time
import uuid

cwd, name = sys.argv[1], sys.argv[2]
sid = str(uuid.uuid4())
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AMUX_"))}
env["TERM"] = "xterm-256color"
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe("claude", ["claude", "--session-id", sid], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
MARKERS = ["for shortcuts", "❯", "Try \"", "bypass", "trust", "Welcome", "/help", "? for", "accept edits", "auto mode", "esc to", "Enter to"]
seen = {}
text = ""
t0 = time.time()
typed_at = None
titled_at = None
quiet_since = None
while time.time() - t0 < 25:
    r, _, _ = select.select([fd], [], [], 0.2)
    now = time.time() - t0
    if r:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        if b"\x1b[6n" in chunk:
            os.write(fd, b"\x1b[1;1R")
        text += re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", " ", chunk.decode("utf-8", "replace"))
        for mk in MARKERS:
            if mk not in seen and mk in text:
                seen[mk] = round(now, 1)
        quiet_since = None
    else:
        quiet_since = quiet_since or now
    if typed_at is None and "❯" in seen and "trust" not in seen and now - seen["❯"] > 0.5:
        os.write(fd, f"/rename {name}".encode())
        time.sleep(0.3)
        os.write(fd, b"\r")
        typed_at = round(time.time() - t0, 1)
    if typed_at is not None and titled_at is None:
        hits = glob.glob(os.path.expanduser(f"~/.claude/projects/*/{sid}.jsonl"))
        if hits and "custom-title" in open(hits[0], encoding="utf-8", errors="replace").read():
            titled_at = round(time.time() - t0, 1)
            break
for _ in range(2):
    try:
        os.write(fd, b"\x03")
    except OSError:
        pass
    time.sleep(0.5)
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
print("markers first seen (s):", seen)
print("typed /rename at:", typed_at, "title in transcript at:", titled_at, "session:", sid[:8])
import json  # noqa: E402
for hit in glob.glob(os.path.expanduser(f"~/.claude/projects/*/{sid}.jsonl")):
    for line in open(hit, encoding="utf-8", errors="replace"):
        o = json.loads(line)
        if o.get("type") == "custom-title":
            print("customTitle:", repr(o.get("customTitle")))
