"""Per prompt: was the context over the auto-compact line when a new prompt
came in, and did a compaction happen before the reply? No content printed.

A prompt is a main-chain user line that is not a tool result. "Over" means the
last reply's context (input + cache_creation + cache_read) was at least LINE
tokens (argv[2], default 470000, just above where auto compactions started).
For each session changed in the last N days (argv[1]) with a reply past LINE:
  over      prompts that arrived over the line
  compacted those followed by a compact_boundary before the next reply
  missed    those answered without a compaction (ctx before each, in k)
  midturn   largest context reached inside a turn that started under LINE
"""
import glob
import json
import os
import sys
import time

days = float(sys.argv[1]) if len(sys.argv) > 1 else 14
LINE = int(sys.argv[2]) if len(sys.argv) > 2 else 470_000
since = time.time() - days * 86400


def is_prompt(o):
    if o.get("type") != "user" or o.get("isSidechain") or o.get("isMeta"):
        return False
    c = (o.get("message") or {}).get("content")
    if isinstance(c, str):
        return True
    if isinstance(c, list):
        return not any(isinstance(b, dict) and b.get("type") == "tool_result" for b in c)
    return False


rows = []
for path in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
    st = os.stat(path)
    if st.st_mtime < since:
        continue
    entry = None
    last = 0
    pending = None  # ctx before the prompt that arrived over the line
    turn_start = 0
    over = compacted = 0
    missed = []
    midturn = 0
    peak = 0
    prompts = 0
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            entry = entry or o.get("entrypoint")
            if o.get("type") == "system" and o.get("subtype") == "compact_boundary":
                if pending is not None:
                    compacted += 1
                    pending = None
                last = 0
                continue
            if is_prompt(o):
                prompts += 1
                turn_start = last
                if last >= LINE:
                    over += 1
                    pending = last
                continue
            if o.get("type") == "assistant" and not o.get("isSidechain"):
                msg = o.get("message") or {}
                if msg.get("model") == "<synthetic>":
                    continue
                u = msg.get("usage") or {}
                ctx = (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) + (u.get("cache_read_input_tokens") or 0)
                if ctx == 0:
                    continue
                if pending is not None:
                    missed.append(pending // 1000)
                    pending = None
                if turn_start < LINE:
                    midturn = max(midturn, ctx)
                last = ctx
                peak = max(peak, ctx)
    if peak < LINE:
        continue
    rows.append((st.st_mtime, entry, prompts, over, compacted, missed, midturn, os.path.basename(path)[:8]))

rows.sort()
print(f"{'modified':12} {'entry':8} prompts over compacted missed(ctx k before prompt)        midturn_max  id")
tot = {}
for mt, entry, prompts, over, compacted, missed, midturn, sid in rows:
    t = tot.setdefault(entry, [0, 0, 0, 0])
    t[0] += 1; t[1] += over; t[2] += compacted; t[3] += len(missed)
    print(f"{time.strftime('%m-%d %H:%M', time.localtime(mt)):12} {str(entry):8} {prompts:7} {over:4} {compacted:9} {len(missed):3} {str(missed)[:36]:36} {midturn:10}  {sid}")
print()
for e, (n, over, comp, miss) in tot.items():
    print(f"{e}: sessions={n} prompts_over_line={over} compacted={comp} missed={miss}")
