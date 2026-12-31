"""Try clip D's task on a few modules with Claude Code alone: no amux, no
recording, started the way amux's chat mode starts it (chat_args in
src-tauri/src/chat.rs). Then report how the subagents' edits spread over
time: counts and times only, never a file's content. For tuning the
orbit-kit rules (make-repos.py) before a twenty-agent take.

  python3 -I scripts/perf/demo/pilot.py <module,module,...> [--model sonnet] [--timeout 900]
  python3 -I scripts/perf/demo/pilot.py --report <session-id>     # report only

The repo must be fresh (remove /tmp/dev/orbit-kit, then make-repos.py --add).
None of this shell's AMUX_* / CLAUDE* variables reach the child (they point
at the person's amux and Claude), and AMUX_SOCKET goes to a socket that does
not exist (as chat.rs does for its own probe), so the hooks' `amux notify`
reaches no amux.
"""
import glob
import json
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime

REPO = "/tmp/dev/orbit-kit"
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
PROJ = os.path.expanduser("~/.claude/projects/-tmp-dev-orbit-kit")
EDITS = ("Edit", "Write", "MultiEdit")

args = sys.argv[1:]


def opt(name, default):
    return args[args.index(name) + 1] if name in args else default


def stamp(o):
    t = o.get("timestamp")
    return datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp() if t else None


def lines_of(path):
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                yield json.loads(line)
            except ValueError:
                pass


def report(session):
    main = os.path.join(PROJ, session + ".jsonl")
    t0, calls, msgs = None, 0, set()
    for o in lines_of(main):
        c = (o.get("message") or {}).get("content")
        if o.get("type") == "assistant" and isinstance(c, list):
            for x in c:
                if isinstance(x, dict) and x.get("type") == "tool_use" and x.get("name") in ("Agent", "Task"):
                    calls += 1
                    msgs.add((o.get("message") or {}).get("id"))
                    t0 = t0 if t0 is not None else stamp(o)
    print(f"main: Agent calls {calls} in {len(msgs)} message(s)")
    if t0 is None:
        return
    rows, home_hits = [], 0
    user = os.environ.get("USER", "")
    for path in [main] + sorted(glob.glob(os.path.join(PROJ, session, "subagents", "*.jsonl"))):
        with open(path, encoding="utf-8") as f:
            text = f.read()
        home_hits += text.count("/home/") + (text.count(user) if user else 0)
    for f in sorted(glob.glob(os.path.join(PROJ, session, "subagents", "*.jsonl"))):
        first = last = None
        ev, errors = [], 0
        for o in lines_of(f):
            t = stamp(o)
            if t is None:
                continue
            first = t if first is None else min(first, t)
            last = t if last is None else max(last, t)
            c = (o.get("message") or {}).get("content")
            if not isinstance(c, list):
                continue
            for x in c:
                if not isinstance(x, dict):
                    continue
                if o.get("type") == "assistant" and x.get("type") == "tool_use":
                    i = x.get("input") or {}
                    p = str(i.get("file_path", ""))
                    kind = "src" if "/src/" in p else "test" if "/test/" in p else "-"
                    body = i.get("new_string") or i.get("content") or ""
                    ev.append((t - t0, x.get("name"), kind, body.count("\n") + (1 if body else 0)))
                elif o.get("type") == "user" and x.get("type") == "tool_result" and x.get("is_error"):
                    errors += 1
        ed = [e for e in ev if e[1] in EDITS]
        times = [e[0] for e in ed]
        gaps = [b - a for a, b in zip(times, times[1:])]
        rows.append({
            "life": (first - t0, last - t0),
            "edit": sum(1 for e in ed if e[1] == "Edit"),
            "w_src": sum(1 for e in ed if e[1] == "Write" and e[2] == "src"),
            "w_test": sum(1 for e in ed if e[1] == "Write" and e[2] == "test"),
            "multi": sum(1 for e in ed if e[1] == "MultiEdit"),
            "bash": sum(1 for e in ev if e[1] == "Bash"),
            "errors": errors,
            "first": times[0] if times else None,
            "last": times[-1] if times else None,
            "gap": max(gaps) if gaps else None,
            "sizes": [e[3] for e in ed],
        })
    rows.sort(key=lambda r: r["life"][0])
    print(" life(s)        edits  Write src/test  Multi Bash err  first~last  spread  max gap  lines per edit")
    for r in rows:
        a, b = r["life"]
        fl = f"{r['first']:5.1f}~{r['last']:5.1f}" if r["first"] is not None else "    -     "
        sp = f"{r['last'] - r['first']:5.1f}" if r["first"] is not None else "  -  "
        gp = f"{r['gap']:5.1f}" if r["gap"] is not None else "  -  "
        print(f" {a:5.1f}~{b:5.1f}   {r['edit']:5}  {r['w_src']:4}/{r['w_test']:<4}     {r['multi']:4} {r['bash']:4} {r['errors']:3}  {fl}  {sp}   {gp}    {r['sizes']}")
    firsts = [r["first"] for r in rows if r["first"] is not None]
    lasts = [r["last"] for r in rows if r["last"] is not None]
    if firsts and lasts:
        both = min(lasts) - max(firsts)
        print(f"all editing together: {max(firsts):.1f}~{min(lasts):.1f}s ({both:.1f}s)" if both > 0 else "all editing together: never")
    print(f"subagents {len(rows)} | home-path or user-name hits in transcripts: {home_hits}")


if args and args[0] == "--report":
    report(args[1])
    sys.exit(0)

mods = [m for m in args[0].split(",") if m]
MODEL = opt("--model", "sonnet")
TIMEOUT = float(opt("--timeout", "900"))
with open(os.path.join(ROOT, "src-tauri", "src", "chat.rs"), encoding="utf-8") as f:
    SYSTEM = re.search(r'const CHAT_SYSTEM_PROMPT: &str = r#"(.*?)"#;', f.read(), re.S).group(1)
n = len(mods)
listing = ", ".join(f"src/{m}.js" for m in mods)
# Clip D's prompt (scripts/perf/demo-clips.ts), for n named modules.
PROMPT = (
    f"src 아래 모듈 {n}개({listing})에 JSDoc 과 잘못된 입력이면 TypeError 를 던지는 검사를 넣고, "
    f"test/ 에 모듈마다 node:test 테스트 파일도 써 줘. 모듈마다 서브에이전트(sonnet) 하나씩, "
    f"{n}개를 한 메시지에서 한꺼번에 백그라운드로 띄워. 서브에이전트에게는 "
    f"'src/x.js: JSDoc, TypeError 검사, test/x.test.js' 처럼 한 줄로만 주고, 셸 명령과 실행 확인은 하지 마. "
    f"정리는 {n}개가 다 끝난 뒤 한 번만 짧게."
)
env = {k: v for k, v in os.environ.items() if not k.startswith(("AMUX_", "CLAUDE"))}
env["AMUX_SOCKET"] = "/nonexistent/amux.sock"
out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pilot-" + time.strftime("%H%M%S"))
os.makedirs(out_dir)
cmd = [
    "claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--include-partial-messages", "--append-system-prompt", SYSTEM,
    "--model", MODEL, "--permission-mode", "acceptEdits", "--effort", "medium",
]
proc = subprocess.Popen(
    cmd, cwd=REPO, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
    stderr=open(os.path.join(out_dir, "stderr.log"), "w"), text=True, bufsize=1, start_new_session=True,
)
print("pid", proc.pid, "out", out_dir, flush=True)
lines = queue.Queue()
threading.Thread(target=lambda: ([lines.put(x) for x in proc.stdout], lines.put(None)), daemon=True).start()
proc.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": PROMPT}]}}) + "\n")
proc.stdin.flush()
start, session, started, ended, quiet_since = time.time(), None, set(), set(), None
with open(os.path.join(out_dir, "stream.jsonl"), "w") as log:
    while time.time() - start < TIMEOUT:
        try:
            line = lines.get(timeout=1)
        except queue.Empty:
            # Every subagent ended and the summary never came: give it 120 s.
            if quiet_since and time.time() - quiet_since > 120:
                print("no summary turn after the last subagent; stopping", flush=True)
                break
            continue
        if line is None:
            print("claude exited", flush=True)
            break
        log.write(line)
        try:
            o = json.loads(line)
        except ValueError:
            continue
        kind, sub = o.get("type"), o.get("subtype")
        if kind == "system" and sub == "init":
            session = o.get("session_id") or session
        elif kind == "system" and sub == "task_started" and o.get("tool_use_id") and (o.get("subagent_type") or o.get("task_type") == "local_agent"):
            started.add(o["tool_use_id"])
            print(f"{time.time() - start:6.1f}s started {len(started)}", flush=True)
        elif kind == "system" and sub == "task_notification" and o.get("tool_use_id"):
            ended.add(o["tool_use_id"])
            print(f"{time.time() - start:6.1f}s ended {len(ended)}/{len(started)}", flush=True)
            if len(started) >= n and started <= ended:
                quiet_since = time.time()
        elif kind == "result":
            print(f"{time.time() - start:6.1f}s result ({o.get('subtype')})", flush=True)
            if len(started) >= n and started <= ended:
                break
    else:
        print("TIMED OUT", flush=True)
try:
    proc.stdin.close()
    proc.wait(timeout=30)
except Exception:
    os.killpg(proc.pid, signal.SIGTERM)
print("session", session, "| started", len(started), "ended", len(ended), f"| {time.time() - start:.0f}s", flush=True)
if session:
    report(session)
