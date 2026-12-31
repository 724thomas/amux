"""Scan Claude Code transcripts for compactions, without printing any content.

For each session file changed in the last N days (argv[1], default 14) prints:
entrypoint (cli = terminal TUI, sdk-cli = `claude -p` such as amux chat),
model, how many auto/manual compactions, the token count each auto one
started at, and the largest context a single reply carried (input +
cache_creation + cache_read, the status line's numerator).
"""
import glob
import json
import os
import sys
import time

days = float(sys.argv[1]) if len(sys.argv) > 1 else 14
since = time.time() - days * 86400
rows = []
for path in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
    st = os.stat(path)
    if st.st_mtime < since:
        continue
    entry = model = None
    auto, manual, pre = 0, 0, []
    peak = 0
    after_last_compact = 0
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            entry = entry or o.get("entrypoint")
            if o.get("type") == "system" and o.get("subtype") == "compact_boundary":
                meta = o.get("compactMetadata") or {}
                if meta.get("trigger") == "auto":
                    auto += 1
                    pre.append(meta.get("preTokens"))
                else:
                    manual += 1
                after_last_compact = 0
            msg = o.get("message") or {}
            if o.get("type") == "assistant" and not o.get("isSidechain"):
                u = msg.get("usage") or {}
                ctx = (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) + (u.get("cache_read_input_tokens") or 0)
                if msg.get("model") and msg.get("model") != "<synthetic>":
                    model = msg.get("model")
                peak = max(peak, ctx)
                after_last_compact = max(after_last_compact, ctx)
    if peak == 0:
        continue
    rows.append((st.st_mtime, entry, model, auto, manual, pre, peak, os.path.basename(path)[:8]))

rows.sort()
print(f"{'modified':16} {'entry':8} {'model':22} auto manual {'auto preTokens':28} peak_ctx  id")
for mt, entry, model, auto, manual, pre, peak, sid in rows:
    if peak < 150_000 and auto == 0 and manual == 0:
        continue  # short sessions say nothing about the threshold
    print(f"{time.strftime('%m-%d %H:%M', time.localtime(mt)):16} {str(entry):8} {str(model)[:22]:22} {auto:4} {manual:6} {str(pre)[:28]:28} {peak:8}  {sid}")
