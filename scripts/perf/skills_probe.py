# What does a stream-json chat Claude tell us about slash commands and skills?
# Sends no user message (no tokens): initialize only. Prints keys, counts and
# command names (no descriptions' content beyond their length).
import json, os, subprocess, sys, time, select

env = {k: v for k, v in os.environ.items() if not (k.startswith("AMUX_") or k.startswith("CLAUDE"))}
cwd = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--permission-prompt-tool", "stdio"]
p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                     env=env, cwd=cwd, text=True, bufsize=1)

def send(obj):
    p.stdin.write(json.dumps(obj) + "\n"); p.stdin.flush()

def wait_for(req_id, timeout=30):
    end = time.time() + timeout
    while time.time() < end:
        r, _, _ = select.select([p.stdout], [], [], 0.5)
        if not r: continue
        line = p.stdout.readline()
        if not line: break
        try: o = json.loads(line)
        except Exception: continue
        if o.get("type") == "control_response" and o.get("response", {}).get("request_id") == req_id:
            return o["response"]
    return None

send({"type": "control_request", "request_id": "i1", "request": {"subtype": "initialize"}})
init = wait_for("i1")
body = (init or {}).get("response", {})
print("initialize keys:", sorted(body.keys()))
cmds = body.get("commands") or []
print("commands:", len(cmds))
if cmds:
    print("fields of one:", sorted(cmds[0].keys()))
    print("names:", [c.get("name") for c in cmds])
    print("with argumentHint:", sum(1 for c in cmds if c.get("argumentHint")))
    print("description lengths (first 10):", [len(c.get("description") or "") for c in cmds[:10]])
for k in ("agents", "skills", "output_style", "available_output_styles"):
    v = body.get(k)
    if v is not None:
        print(k, ":", (len(v) if isinstance(v, (list, dict)) else v), (sorted(v[0].keys()) if isinstance(v, list) and v and isinstance(v[0], dict) else ""))
p.stdin.close()
try: p.wait(5)
except Exception: p.kill()
