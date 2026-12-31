"""What does `claude -p` (stream-json, as amux's chat runs it) print around a
compaction? Sends "hi", then "/compact", and prints every system line's
subtype, its keys, `status` values and the numbers in compact metadata.
No reply text is printed. argv[1] = scratch folder to run in.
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
    ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", "haiku"],
    cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
)
t0 = time.time()
lines = []


def reader():
    for line in p.stdout:
        try:
            o = json.loads(line)
        except ValueError:
            continue
        lines.append((round(time.time() - t0, 1), o))


threading.Thread(target=reader, daemon=True).start()


def send(text):
    p.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
    p.stdin.flush()


def results():
    return sum(1 for _, o in lines if o.get("type") == "result")


send("hi, reply with one word")
end = time.time() + 60
while results() < 1 and time.time() < end:
    time.sleep(0.3)
send("/compact")
end = time.time() + 120
while results() < 2 and time.time() < end:
    time.sleep(0.3)
time.sleep(1)
p.stdin.close()
try:
    p.wait(timeout=20)
except subprocess.TimeoutExpired:
    p.kill()

for t, o in lines:
    ty = o.get("type")
    if ty == "system":
        sub = o.get("subtype")
        if sub in ("hook_started", "hook_response"):
            continue
        keys = sorted(k for k in o.keys() if k not in ("type", "subtype", "uuid", "session_id"))
        extra = ""
        if sub == "status":
            extra = f"status={o.get('status')!r} compact_result={o.get('compact_result')!r}"
        if sub == "compact_boundary":
            meta = o.get("compact_metadata") or o.get("compactMetadata") or {}
            extra = "meta=" + json.dumps({k: v for k, v in meta.items() if isinstance(v, (int, float, str, bool)) and k != "summary"})[:300]
        print(t, "system", sub, keys if sub not in ("init",) else "", extra)
    elif ty == "result":
        print(t, "result", o.get("subtype"), "usage_in=", (o.get("usage") or {}).get("input_tokens"))
    elif ty == "user":
        c = (o.get("message") or {}).get("content")
        kind = "str" if isinstance(c, str) else ",".join(sorted({b.get("type", "?") for b in c if isinstance(b, dict)})) if isinstance(c, list) else type(c).__name__
        print(t, "user", kind, "isReplay" if o.get("isReplay") else "", "isSynthetic" if o.get("isSynthetic") else "", "isCompactSummary" if o.get("isCompactSummary") else "")
    elif ty == "assistant":
        print(t, "assistant")
    else:
        print(t, ty)
