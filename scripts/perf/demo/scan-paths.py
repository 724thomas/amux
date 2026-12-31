"""Where did the demo Claude sessions put the person's home path (and so
their user name) into something amux may show? Counts per session file,
by kind: a tool call's input (cards and the TUI show these), a tool's
result (the TUI may show its first lines), Claude's own text. Prints
counts and short excerpts only, never whole contents.

  python3 -I scripts/perf/demo/scan-paths.py [since 'YYYY-MM-DD HH:MM']
"""
import glob
import json
import os
import sys
import time

HOME = os.path.expanduser("~")
USER = os.path.basename(HOME)
since = time.mktime(time.strptime(sys.argv[1], "%Y-%m-%d %H:%M")) if len(sys.argv) > 1 else 0
root = os.path.join(HOME, ".claude", "projects")
for d in sorted(glob.glob(os.path.join(root, "-*IdeaProjects-dev-*"))):
    for f in sorted(glob.glob(os.path.join(d, "**", "*.jsonl"), recursive=True)):
        if os.path.getmtime(f) < since:
            continue
        hits, examples = {}, []
        for line in open(f, encoding="utf-8"):
            try:
                o = json.loads(line)
            except ValueError:
                continue
            m = o.get("message") or {}
            c = m.get("content")
            items = c if isinstance(c, list) else ([{"type": "text", "text": c}] if isinstance(c, str) else [])
            for x in items:
                if not isinstance(x, dict):
                    continue
                kind = x.get("type")
                if kind == "tool_use":
                    s, key = json.dumps(x.get("input", {}), ensure_ascii=False), "call:" + x.get("name", "")
                elif kind == "tool_result":
                    s, key = json.dumps(x.get("content"), ensure_ascii=False), "result"
                elif kind == "text":
                    s, key = x.get("text") or "", o.get("type", "") + ":text"
                else:
                    continue
                i = s.find(HOME)
                if i < 0:
                    i = s.find(USER + " ")
                if i >= 0:
                    hits[key] = hits.get(key, 0) + 1
                    if key.startswith("call") and len(examples) < 3:
                        examples.append(s[max(0, i - 40) : i + 50])
        if hits:
            print(os.path.relpath(f, root)[-90:], hits)
            for e in examples:
                print("    ", e.replace(HOME, "~"))
