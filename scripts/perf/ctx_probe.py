# What does the `get_context_usage` control request answer in a `claude -p`
# stream-json chat? Sends no user message (no tokens) unless a session id is
# given to resume: initialize, then get_context_usage. Prints the shape only:
# keys, numbers, and the first few category names (never message text).
#   python3 ctx_probe.py            # fresh conversation
#   python3 ctx_probe.py <session>  # --resume that conversation first
import json, os, subprocess, sys, time, select

env = {k: v for k, v in os.environ.items() if not (k.startswith("AMUX_") or k.startswith("CLAUDE"))}
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--permission-prompt-tool", "stdio"]
if len(sys.argv) > 1:
    args += ["--resume", sys.argv[1]]
cwd = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "probe-proj")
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

def shape(v, depth=0):
    if isinstance(v, dict):
        if depth > 2: return "{...}"
        return {k: shape(x, depth + 1) for k, x in list(v.items())[:25]}
    if isinstance(v, list):
        return [len(v), shape(v[0], depth + 1) if v else None]
    if isinstance(v, str):
        return f"str({len(v)})" if len(v) > 40 else v
    return v

send({"type": "control_request", "request_id": "i1", "request": {"subtype": "initialize"}})
print("init ok:", bool(wait_for("i1")))
t = time.time()
send({"type": "control_request", "request_id": "c1", "request": {"subtype": "get_context_usage"}})
r = wait_for("c1")
print(f"took {time.time() - t:.2f}s subtype:", r and r.get("subtype"), "error:", r and r.get("error"))
print(json.dumps(shape((r or {}).get("response")), ensure_ascii=False, indent=1)[:4000])
p.stdin.close()
try: p.wait(5)
except Exception: p.kill()
