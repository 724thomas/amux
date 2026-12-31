# Turns the e2e collector's log (one JSON line per report) into short lines
# to follow a trial as it runs: steps, the pop-out's cells, the TODOs left,
# finished edits and replays, errors. Reads the log on stdin (tail -F).
#   --quiet: no per-edit lines, and the TODOs left at most once per 15 s
#   (a monitor that gets every edit is cut off for too many events).
import json
import sys

quiet = "--quiet" in sys.argv
t0 = None
last_todo = -1e9
for line in sys.stdin:
    try:
        o = json.loads(line)
    except Exception:
        print("raw", line.strip()[:200], flush=True)
        continue
    t0 = t0 or o["t"]
    msg = o.get("msg")
    d = o.get("data")
    ts = f"{(o['t'] - t0) / 1000:.0f}s"
    if msg == "todo" and quiet:
        done = all(v == 0 for v in d.values())
        if not done and o["t"] - last_todo < 15000:
            continue
        last_todo = o["t"]
    if msg == "act":
        if quiet:
            continue
        e = d["e"]
        if "고쳤습니다" in e or "다시 보여" in e:
            print(ts, "서브칸" if d.get("sub") else "부모칸", e, flush=True)
        continue
    if msg == "cells":
        names = [c["label"].split("▸")[-1].strip() if c["sub"] else "부모 칸" for c in d["cells"]]
        print(ts, "팝업 칸", d["n"], "개:", ", ".join(names), flush=True)
        continue
    print(ts, o.get("w"), msg, json.dumps(d, ensure_ascii=False)[:300] if d is not None else "", flush=True)
