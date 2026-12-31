# Does a stream-json chat Claude run a slash command sent as a user message?
# Sends one local command (default /context, which needs no model call) and
# prints the line types that come back, the result's cost and turns, and the
# shape (not content) of anything carrying the command's output.
import json, os, subprocess, sys, time, select

env = {k: v for k, v in os.environ.items() if not (k.startswith("AMUX_") or k.startswith("CLAUDE"))}
cmd = sys.argv[1] if len(sys.argv) > 1 else "/context"
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--permission-prompt-tool", "stdio"]
p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                     env=env, cwd=os.path.dirname(os.path.abspath(__file__)), text=True, bufsize=1)

def send(obj):
    p.stdin.write(json.dumps(obj) + "\n"); p.stdin.flush()

send({"type": "control_request", "request_id": "i1", "request": {"subtype": "initialize"}})
send({"type": "user", "message": {"role": "user", "content": cmd}})
end = time.time() + 60
while time.time() < end:
    r, _, _ = select.select([p.stdout], [], [], 0.5)
    if not r: continue
    line = p.stdout.readline()
    if not line: break
    try: o = json.loads(line)
    except Exception: continue
    t = o.get("type"); st = o.get("subtype")
    if t == "control_response": print("control_response"); continue
    if t == "stream_event": continue
    info = {"type": t, "subtype": st}
    if t in ("user", "assistant"):
        c = (o.get("message") or {}).get("content")
        if isinstance(c, str):
            info["content"] = "str len %d, tags %s" % (len(c), sorted(set(x.split(">")[0] for x in c.split("<")[1:] if x and not x.startswith("/")))[:4])
        elif isinstance(c, list):
            info["content"] = [b.get("type") for b in c]
        info["isReplay"] = o.get("isReplay")
    if t == "system" and st == "init":
        info["slash_commands"] = len(o.get("slash_commands") or [])
        info["skills"] = len(o.get("skills") or []) if o.get("skills") is not None else None
    if t == "result":
        info.update({k: o.get(k) for k in ("is_error", "num_turns", "total_cost_usd", "duration_api_ms")})
        info["result"] = "len %d" % len(o.get("result") or "")
        info["usage_in"] = (o.get("usage") or {}).get("input_tokens")
        print(info); break
    print(info)
p.stdin.close()
try: p.wait(5)
except Exception: p.kill()
