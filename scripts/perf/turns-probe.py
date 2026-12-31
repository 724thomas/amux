"""Two messages, the second sent while the first turn runs: absorbed into it,
or a turn of its own? Records every stdout line of `claude -p` (stream-json,
as amux's chat runs it) to argv[2] for replaying through the reducer, and
prints the init/result order. argv[1] = scratch folder, argv[3] = mode:
  tool  first message runs `sleep 12` (absorbed in the earlier probe)
  text  first message is a long tool-free answer
argv[4] = seconds before the second message (default 2).
"""
import json
import os
import subprocess
import sys
import threading
import time

cwd, out, mode = sys.argv[1], sys.argv[2], sys.argv[3]
gap = float(sys.argv[4]) if len(sys.argv) > 4 else 2
env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AMUX_"))}
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--include-partial-messages", "--model", "haiku"]
if mode == "tool":
    args += ["--allowedTools", "Bash(sleep *)"]
p = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                     stderr=subprocess.DEVNULL, text=True)
t0 = time.time()
raw = []


def reader():
    for line in p.stdout:
        raw.append(line.rstrip("\n"))


threading.Thread(target=reader, daemon=True).start()


def send(text):
    p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
    p.stdin.flush()
    raw.append(json.dumps({"_sent": round(time.time() - t0, 1)}))


first = ("Run the bash command `sleep 12` (one call), then reply with exactly DONE1." if mode == "tool"
         else "Write about 400 words on the history of tea, then end with DONE1.")
send(first)
time.sleep(gap)
send("Reply with exactly DONE2.")


def count(kind):
    n = 0
    for line in raw:
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if kind == "result" and o.get("type") == "result":
            n += 1
    return n


end = time.time() + 120
while time.time() < end:
    if count("result") >= 2:
        break
    if count("result") == 1:
        time.sleep(12)
        break
    time.sleep(0.5)
time.sleep(1)
p.stdin.close()
try:
    p.wait(timeout=20)
except subprocess.TimeoutExpired:
    p.kill()
with open(out, "w") as f:
    f.write("\n".join(raw) + "\n")
order = []
for line in raw:
    o = json.loads(line)
    if "_sent" in o:
        order.append("SENT")
    elif o.get("type") == "system" and o.get("subtype") == "init":
        order.append("init")
    elif o.get("type") == "result":
        r = str(o.get("result", ""))
        order.append(f"result(DONE1={'DONE1' in r},DONE2={'DONE2' in r})")
print(mode, "order:", " ".join(order))
