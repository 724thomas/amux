# How do a subagent's edits reach a stream-json chat Claude's stdout, and when
# do they show up on disk? Runs a real (Haiku) chat Claude in a throwaway
# project with amux's chat flags, asks it to have a subagent edit one file
# (mode fg: an ordinary Agent call, bg: run_in_background), and prints, with
# times since sending: the subagent's stdout lines (type, stream event type,
# tool names), the main Agent call, when the subagent's transcript on disk
# first holds the Edit, and when the file itself changed.
import json, os, subprocess, sys, time, select, glob

mode = sys.argv[1] if len(sys.argv) > 1 else "fg"
here = os.path.dirname(os.path.abspath(__file__))
proj = os.path.join(here, "probe-proj")
os.makedirs(proj, exist_ok=True)
target = os.path.join(proj, "notes.txt")
open(target, "w").write("alpha\nbeta\ngamma\n")
first = open(target).read()

env = {k: v for k, v in os.environ.items() if not (k.startswith("AMUX_") or k.startswith("CLAUDE"))}
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--include-partial-messages", "--permission-prompt-tool", "stdio",
        "--permission-mode", "acceptEdits", "--model", "claude-haiku-4-5-20251001"]
p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                     env=env, cwd=proj, text=True, bufsize=1)

def send(obj):
    p.stdin.write(json.dumps(obj) + "\n"); p.stdin.flush()

bg = mode == "bg"
ask = ("Use the Agent tool (subagent_type general-purpose) to edit notes.txt in the current directory: "
       "the subagent must change the line 'beta' to 'BETA' using the Edit tool. Do not edit the file yourself. "
       + ("Launch the agent with run_in_background set to true and end your turn right away. "
          "When you are told it finished, reply with the single word done." if bg else
          "After the agent finishes, reply with the single word done."))
send({"type": "control_request", "request_id": "i1", "request": {"subtype": "initialize"}})
t0 = time.time()
send({"type": "user", "message": {"role": "user", "content": ask}})
T = lambda: round(time.time() - t0, 2)

session = None
sub_counts = {}
seen_disk_edit = None
file_changed = None
results = 0
cost = 0.0
end = time.time() + 240
def disk_check():
    global seen_disk_edit, file_changed
    if file_changed is None and open(target).read() != first:
        file_changed = T(); print(f"[{file_changed}] file on disk changed")
    if seen_disk_edit is None and session:
        for f in glob.glob(os.path.expanduser(f"~/.claude/projects/*/{session}/subagents/agent-*.jsonl")):
            for ln in open(f, errors="ignore"):
                try: e = json.loads(ln)
                except Exception: continue
                if e.get("type") != "assistant": continue
                if any(b.get("type") == "tool_use" and b.get("name") == "Edit" for b in (e.get("message") or {}).get("content") or []):
                    seen_disk_edit = T(); print(f"[{seen_disk_edit}] subagent transcript on disk holds the Edit call")
                    return
while time.time() < end:
    disk_check()
    r, _, _ = select.select([p.stdout], [], [], 0.05)
    if not r: continue
    line = p.stdout.readline()
    if not line: break
    try: o = json.loads(line)
    except Exception: continue
    t = o.get("type")
    if t == "system" and o.get("subtype") == "init": session = o.get("session_id")
    if t == "control_request" and (o.get("request") or {}).get("subtype") == "can_use_tool":
        rq = o["request"]
        print(f"[{T()}] permission asked: {rq.get('tool_name')} (parent={bool(o.get('parent_tool_use_id') or rq.get('agent_id'))})")
        send({"type": "control_response", "response": {"subtype": "success", "request_id": o["request_id"],
              "response": {"behavior": "allow", "updatedInput": rq.get("input", {})}}})
        continue
    parent = o.get("parent_tool_use_id")
    if parent:
        if t == "stream_event":
            ev = (o.get("event") or {}).get("type"); key = "stream_event:" + str(ev)
            sub_counts[key] = sub_counts.get(key, 0) + 1
            if sub_counts[key] <= 2 or ev == "content_block_start":
                cb = (o.get("event") or {}).get("content_block") or {}
                print(f"[{T()}] SUB stream_event {ev} {cb.get('type','')} {cb.get('name','')}")
        else:
            c = (o.get("message") or {}).get("content")
            kinds = [(b.get("type"), b.get("name")) for b in c] if isinstance(c, list) else type(c).__name__
            print(f"[{T()}] SUB {t} {kinds}")
        continue
    if t == "assistant":
        for b in (o.get("message") or {}).get("content") or []:
            if b.get("type") == "tool_use":
                inp = b.get("input") or {}
                print(f"[{T()}] MAIN tool_use {b.get('name')} id={b.get('id')} run_in_background={inp.get('run_in_background')}")
    elif t == "user":
        c = (o.get("message") or {}).get("content")
        if isinstance(c, list) and any(b.get("type") == "tool_result" for b in c): print(f"[{T()}] MAIN tool_result")
        elif isinstance(c, str): print(f"[{T()}] MAIN user str len {len(c)}")
    elif t == "system":
        st = o.get("subtype")
        if st in ("init", "hook_started", "hook_response", "status", "thinking_tokens"): continue
        if str(st).startswith("task_") or st == "background_tasks_changed":
            small = {}
            for k, v in o.items():
                if k in ("type", "subtype", "uuid", "session_id"): continue
                if isinstance(v, str): small[k] = v if len(v) <= 40 else f"<str {len(v)}>"
                elif isinstance(v, (int, float, bool)) or v is None: small[k] = v
                else: small[k] = f"<{type(v).__name__} {len(v)}>"
            print(f"[{T()}] system {st} {small}")
        else: print(f"[{T()}] system {st}")
    elif t == "result":
        results += 1; cost += o.get("total_cost_usd") or 0
        print(f"[{T()}] result #{results} turns={o.get('num_turns')} cost_usd={o.get('total_cost_usd')}")
        # The subagent may run on after the main turn (backgrounded): wait for
        # the turn that follows its end.
        if results >= 2 or (file_changed is not None and results >= 1 and not bg): break
disk_check()
print("subagent stdout line counts:", sub_counts)
print("final file changed:", open(target).read() != first, "total cost_usd ~", round(cost, 4))
p.stdin.close()
try: p.wait(10)
except Exception: p.kill()
