"""Which effort a fresh `claude -p` actually runs with, per way of asking.

Starts Claude Code the way the amux chat does (stream-json in and out), asks
for its settings over the control channel (no model call, nothing billed),
and prints `applied.effort` for each case:
  baseline:  nothing set
  env:       CLAUDE_CODE_EFFORT_LEVEL=max
  settings:  --settings '{"effortLevel":"max"}'
  flag:      --effort max
Run with `python3 -I scripts/perf/effort-probe.py` from the repo. The
environment is stripped of AMUX_* and CLAUDE* first, and no transcript is
kept (--no-session-persistence).
"""
import json
import os
import subprocess
import sys
import time

CLAUDE = os.path.expanduser("~/.local/bin/claude")
CWD = os.path.dirname(os.path.abspath(__file__))
BASE = [
    CLAUDE, "-p", "--input-format", "stream-json", "--output-format", "stream-json",
    "--verbose", "--no-session-persistence",
]
CASES = {
    "baseline": ([], {}),
    "env": ([], {"CLAUDE_CODE_EFFORT_LEVEL": "max"}),
    "settings": (["--settings", json.dumps({"effortLevel": "max"})], {}),
    "flag": (["--effort", "max"], {}),
    "setenv": (["--settings", json.dumps({"env": {"CLAUDE_CODE_EFFORT_LEVEL": "max"}})], {}),
}
# After start: the chat's effort menu changing it live (apply_flag_settings).
LIVE = {"subtype": "apply_flag_settings", "settings": {"effortLevel": "high"}}


def clean_env(extra):
    env = {k: v for k, v in os.environ.items() if not (k.startswith("AMUX_") or k.startswith("CLAUDE"))}
    env.update(extra)
    return env


def ask(p, rid, request):
    p.stdin.write(json.dumps({"type": "control_request", "request_id": rid, "request": request}) + "\n")
    p.stdin.flush()
    end = time.time() + 30
    while time.time() < end:
        line = p.stdout.readline()
        if not line:
            return None
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        resp = obj.get("response") or {}
        if obj.get("type") == "control_response" and resp.get("request_id") == rid:
            return resp
    return None


def effort_of(resp):
    if resp is None:
        return None
    body = resp.get("response") or {}
    return {"applied.effort": (body.get("applied") or {}).get("effort"),
            "effective.effortLevel": (body.get("effective") or {}).get("effortLevel"),
            "subtype": resp.get("subtype"), "error": resp.get("error")}


def probe(args, extra, live=False):
    p = subprocess.Popen(BASE + args, cwd=CWD, env=clean_env(extra), stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    found = effort_of(ask(p, "probe-1", {"subtype": "get_settings"}))
    if live:
        changed = ask(p, "probe-2", LIVE)
        after = effort_of(ask(p, "probe-3", {"subtype": "get_settings"}))
        found = {"start": found, "live change": (changed or {}).get("subtype"), "after": after}
    p.stdin.close()
    try:
        p.wait(timeout=10)
    except subprocess.TimeoutExpired:
        p.kill()
        p.wait()
    err = p.stderr.read().strip().splitlines()
    return found, err[-1][:200] if err else ""


only = sys.argv[1:]
for name, (args, extra) in CASES.items():
    if only and name not in only:
        continue
    result, err = probe(args, extra)
    print(f"{name:9s} {result} {('stderr: ' + err) if err else ''}")
    sys.stdout.flush()
# Does the chat's effort menu still change it with the variable set?
for name in ("env", "flag", "baseline"):
    if only and name not in only:
        continue
    args, extra = CASES[name]
    result, err = probe(args, extra, live=True)
    print(f"{name}+live {result} {('stderr: ' + err) if err else ''}")
