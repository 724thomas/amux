"""How chat-mode (sdk-cli) sessions handled messages sent while Claude was
busy, from the transcripts' queue-operation lines. No content printed.

Per session changed in the last N days (argv[1], default 7): how many messages
were queued (enqueue), started as their own turn (dequeue), or taken into the
running turn (remove), and how many turns ended (system turn_duration). The
keys of the first remove line are printed once, to see what it carries.
"""
import glob
import json
import os
import sys
import time
from collections import Counter

days = float(sys.argv[1]) if len(sys.argv) > 1 else 7
since = time.time() - days * 86400
shown_keys = False
tot = Counter()
print(f"{'modified':12} {'entry':8} enqueue dequeue remove other  turn_end  prompts  id")
for path in sorted(glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")), key=os.path.getmtime):
    if os.path.getmtime(path) < since:
        continue
    c = Counter()
    entry = None
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            entry = entry or o.get("entrypoint")
            if o.get("type") == "queue-operation":
                op = o.get("operation")
                c[op if op in ("enqueue", "dequeue", "remove") else "other"] += 1
                if op == "remove" and not shown_keys:
                    print("remove line keys:", sorted(o.keys()))
                    shown_keys = True
            elif o.get("type") == "system" and o.get("subtype") == "turn_duration":
                c["turn_end"] += 1
            elif o.get("type") == "user" and not o.get("isSidechain") and not o.get("isMeta"):
                cont = (o.get("message") or {}).get("content")
                if isinstance(cont, str) or (isinstance(cont, list) and not any(isinstance(b, dict) and b.get("type") == "tool_result" for b in cont)):
                    c["prompts"] += 1
    if entry != "sdk-cli" or c["enqueue"] == 0:
        continue
    tot.update(c)
    print(f"{time.strftime('%m-%d %H:%M', time.localtime(os.path.getmtime(path))):12} {entry:8} {c['enqueue']:7} {c['dequeue']:7} {c['remove']:6} {c['other']:5} {c['turn_end']:9} {c['prompts']:8}  {os.path.basename(path)[:8]}")
print("total:", dict(tot))
