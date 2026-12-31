# Does `apply_flag_settings {effortLevel}` change effort in a running
# `claude -p` stream-json chat? Sends no user message (no tokens): initialize,
# get_settings, apply, get_settings again. Prints subtypes and effort fields only.
import json, os, subprocess, sys, time, select

env = {k: v for k, v in os.environ.items() if not (k.startswith("AMUX_") or k.startswith("CLAUDE"))}
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--permission-prompt-tool", "stdio"]
if len(sys.argv) > 1 and sys.argv[1] != "-":
    args += ["--effort", sys.argv[1]]
p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                     env=env, cwd=os.path.dirname(os.path.abspath(__file__)), text=True, bufsize=1)

def send(obj):
    p.stdin.write(json.dumps(obj) + "\n"); p.stdin.flush()

def wait_for(req_id, timeout=20):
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

def effort_of(resp):
    if not resp: return None
    body = resp.get("response") or {}
    eff = body.get("effective") or body.get("settings") or {}
    return {"applied": body.get("applied"), "subtype": resp.get("subtype"), "effective.effortLevel": eff.get("effortLevel") if isinstance(eff, dict) else None,
            "keys": sorted(body.keys())[:8], "error": resp.get("error")}

send({"type": "control_request", "request_id": "i1", "request": {"subtype": "initialize"}})
init = wait_for("i1")
models = (init or {}).get("response", {}).get("models", [])
print("models:", [(m.get("value"), m.get("supportsEffort"), m.get("supportedEffortLevels")) for m in models])
send({"type": "control_request", "request_id": "g1", "request": {"subtype": "get_settings"}})
print("before:", effort_of(wait_for("g1")))
send({"type": "control_request", "request_id": "a1", "request": {"subtype": "apply_flag_settings", "settings": {"effortLevel": sys.argv[2] if len(sys.argv) > 2 else "low"}}})
r = wait_for("a1")
print("apply:", r and {"subtype": r.get("subtype"), "error": r.get("error")})
send({"type": "control_request", "request_id": "g2", "request": {"subtype": "get_settings"}})
print("after:", effort_of(wait_for("g2")))
p.stdin.close()
try: p.wait(5)
except Exception: p.kill()
