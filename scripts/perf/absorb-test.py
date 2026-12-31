"""Does a message sent while a turn runs get its own turn in stream-json mode?

Starts `claude -p` the way amux's chat does (stream-json in and out) in
argv[1], sends a first message that keeps Claude busy (`sleep 12`), a second
one 4 s later, and prints the stdout line types in order (no reply text,
only whether our own markers DONE1/DONE2 show up in a result).
"""
import json
import os
import subprocess
import sys
import threading
import time

cwd = sys.argv[1]
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AMUX_"))}
p = subprocess.Popen(
    ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
     "--model", "haiku", "--allowedTools", "Bash(sleep *)"],
    cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
)
t0 = time.time()
events = []


def reader():
    for line in p.stdout:
        try:
            o = json.loads(line)
        except ValueError:
            continue
        t = o.get("type")
        sub = o.get("subtype") or ""
        extra = ""
        if t == "result":
            r = str(o.get("result", ""))
            extra = f"DONE1={'DONE1' in r} DONE2={'DONE2' in r}"
        if t == "user":
            c = (o.get("message") or {}).get("content")
            tr = isinstance(c, list) and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in c)
            extra = "tool_result" if tr else "user-echo"
        if t == "system" and sub not in ("init", "status"):
            extra = ",".join(sorted(k for k in o.keys() if k not in ("type", "subtype", "session_id", "uuid")))[:80]
        events.append((round(time.time() - t0, 1), t, sub, extra))


th = threading.Thread(target=reader, daemon=True)
th.start()


def send(text):
    p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
    p.stdin.flush()


send("Run the bash command `sleep 12` (one call), then reply with exactly DONE1.")
time.sleep(4)
send("Also: when you finish, end your reply with DONE2.")
sent2 = time.time() - t0
end = time.time() + 90
while time.time() < end:
    results = sum(1 for e in events if e[1] == "result")
    if results >= 2:
        break
    if results == 1 and time.time() - max(e[0] for e in events if e[1] == "result") - t0 > 15:
        break
    time.sleep(0.5)
p.stdin.close()
try:
    p.wait(timeout=20)
except subprocess.TimeoutExpired:
    p.kill()
print(f"second message sent at {sent2:.1f}s")
for e in events:
    if e[1] in ("assistant",):
        continue
    print(e)
print("init:", sum(1 for e in events if e[1] == "system" and e[2] == "init"),
      "result:", sum(1 for e in events if e[1] == "result"),
      "assistant lines:", sum(1 for e in events if e[1] == "assistant"))
