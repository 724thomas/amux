"""Try several Claude accounts end to end, in an amux of its own.

usage: run.py PHASE...
  run.py accounts accounts2     add one, sign in, switch a chat and a terminal,
                                hit a limit; then start amux again: restore,
                                another account's conversation, removing it
  run.py accounts3 accounts4    from the added account to the own login, and
                                what a restart makes of that
  run.py accounts5              the bugs found on 2026-12-29, once each

About a minute a phase. The steps are in scripts/perf/e2e-accounts.ts; the
logins (setup.py) and the API (mock_api.py) are fakes, all of it lives under
/tmp/amux-accounts, on a desktop nobody sees. The person's amux, login and
~/.claude are not touched. Everything started here is ended here; the report
and the screenshots stay in /tmp/amux-accounts/run.

Needs the debug app built for the address below. Give every cargo command the
same TAURI_CONFIG, or it is built again for another one:
  TAURI_CONFIG='{"build":{"devUrl":"http://localhost:5273"},"app":{"windows":[{"title":"amux","width":1480,"height":940,"resizable":true,"fullscreen":false}]}}' cargo build -p amux-app
"""
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import dbus

HERE = Path(__file__).absolute().parent
REPO = HERE.parents[2]
# Another folder and other ports, for two runs at the same time. The debug app
# has the first port built in (see above); the page is told the last one.
BASE = Path(os.environ.get("AMUX_LAB_BASE", "/tmp/amux-accounts"))
VITE, API, REPORT = (int(p) for p in os.environ.get("AMUX_LAB_PORTS", "5273,18914,5398").split(","))
LAB, HL, RUN = BASE / "lab", BASE / "hl", BASE / "run"
SOCK = RUN / "amux.sock"
LIST = LAB / "home/.config/amux/claude-accounts/accounts.json"
LIMIT = 150  # seconds for a phase
over, heard = threading.Event(), []
# The phases that begin with a new HOME, and what setup.py is told for it; the
# others go on with what the one before left.
fresh = {"accounts": [], "accounts3": ["signed"], "accounts5": ["signed"]}
# For another run that imports this one: add its phases to `fresh`, what else
# its page may ask for (a message -> what answers it), and more of the app's
# environment.
extra, more_env = {}, {}
t0 = time.time()
shell = camera = None


def log(msg, data=None):
    line = f"{time.time() - t0:6.1f} {msg} {json.dumps(data, ensure_ascii=False) if data is not None else ''}"
    print(line[:1500], flush=True)
    with open(RUN / "report.log", "a") as f:
        f.write(line + "\n")


def wait_for(what, ready, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if ready():
                return
        except (OSError, dbus.DBusException):
            pass
        time.sleep(0.2)
    raise SystemExit(f"{what} did not come up in {seconds} s, see {RUN}")


def start(name, *cmd, **kw):
    return subprocess.Popen([str(c) for c in cmd], stdout=open(RUN / f"{name}.log", "w"), stderr=subprocess.STDOUT, start_new_session=True, **kw)


def end(p):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(p.pid, sig)
            p.wait(8)
            return
        except ProcessLookupError:
            return
        except subprocess.TimeoutExpired:
            pass


# ---- what the page asks for ----

def shot(name):
    # The file viewer opens a window of its own over the main one.
    shell.Eval("Main.overview.hide(); let w = global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'amux'); if (w) w.activate(global.get_current_time()); 'ok'")
    time.sleep(0.4)
    ok, _ = camera.Screenshot(False, False, str(RUN / f"{name}.png"))
    log("shot", [name, bool(ok)])


def notifications():
    """[title, body] of every desktop notification so far, oldest first."""
    calls = (RUN / "notify.log").read_text().split("method call")[1:]
    # The strings of its own, in order: the app, an icon, the title, the body.
    texts = [re.findall(r'^   string "(.*?)"$', c, re.M | re.S) for c in calls if "member=Notify\n" in c]
    return [t[2:4] for t in texts if t and t[0] == "amux"]


def amux(*args, **env):
    env = {"AMUX_SOCKET": str(SOCK), "PATH": "/usr/bin:/bin", "HOME": str(LAB / "home"), **env}
    r = subprocess.run([str(REPO / "target/debug/amux"), *args], env=env, capture_output=True, text=True, timeout=10)
    if r.returncode:
        log(f"amux {args} failed", r.stderr)
    return r.stdout


def answer(pane, want):
    """Pick the option that says `want` on Claude Code's own question."""
    for _ in range(14):
        screen = amux("read-screen", pane)
        cursor = [line for line in screen.splitlines() if "\u276f" in line]
        here = cursor[-1] if cursor else ""
        if "Go Back" in here:  # it asks once more, with this chosen
            key = "Up"
        elif want in screen and want not in here:
            key = "Down"
        elif want in here or "Continue" in here:
            key = "Enter"
        else:
            return
        log("key", [here.strip(), key])
        amux("send-keys", key, AMUX_PANE_ID=pane)
        time.sleep(0.7)


class Report(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        msg, data, out = body["msg"], body.get("data"), ""
        heard.append(msg)
        try:
            if msg in extra:
                out = extra[msg](data) or ""
            elif msg == "shot":
                shot(data)
            elif msg == "screen":
                out = amux("read-screen", data)
            elif msg in ("mode", "next-login", "answer"):  # for mock_api.py and setup.py's `claude`
                (LAB / msg).write_text(data)
                log(msg, data)
            elif msg == "notifications":
                out = json.dumps(notifications())
            elif msg == "looks":  # how often somebody asked who is signed in
                out = str((LAB / "starts.log").read_text().count('"status"'))
            elif msg == "break the list":
                LIST.rename(LIST.with_suffix(".good"))
                LIST.write_text("{ half")
            elif msg == "mend the list":
                LIST.with_suffix(".good").replace(LIST)
            elif msg == "somebody else signs in on B":
                config = LIST.parent / "b0b0b0b0/.claude.json"
                state = json.loads(config.read_text())
                state["oauthAccount"] |= {"accountUuid": "c" * 8 + "-cccc-4ccc-8ccc-" + "c" * 12, "emailAddress": "fake-c@example.com"}
                config.write_text(json.dumps(state))
            elif msg == "answer the terminal's question":
                answer(data, "don't ask again")
            elif msg == "answer with a copy":
                answer(data, "Copy to")
            else:
                log(msg, data)
        except Exception as e:  # noqa: BLE001 - report, keep serving
            log("harness error", repr(e))
        raw = out.encode()
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("content-type", "text/plain; charset=utf-8")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
        if msg in ("done", "FAILED"):
            over.set()


# ---- one phase ----

def run(phase):
    log(f"==== {phase}")
    over.clear()
    heard.clear()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("AMUX_", "CLAUDE"))}
    vite = start(
        f"vite-{phase}", "bunx", "--bun", "vite", "--config", "scripts/perf/vite.e2e.config.ts", "--port", VITE, "--strictPort",
        cwd=REPO, env={**env, "PATH": f"{Path.home()}/.bun/bin:{env['PATH']}", "VITE_AMUX_E2E": phase, "VITE_AMUX_LAB": str(LAB), "VITE_AMUX_REPORT": str(REPORT)},
    )
    app = None
    try:
        wait_for("Vite", lambda: urllib.request.urlopen(f"http://localhost:{VITE}/", timeout=2).read())
        # The own login's usage as amux's poller would have written it.
        now, home = int(time.time()), LAB / "home"
        (RUN / "usage.json").write_text(json.dumps({"fetched_at": now, "five_hour": {"used_percentage": 97.0, "resets_at": now + 4800}, "seven_day": {"used_percentage": 61.0, "resets_at": now + 3 * 86400}}))
        app = start(
            f"app-{phase}", REPO / "target/debug/amux-app", cwd=home,
            env={
                "HOME": str(home), "USER": "lab", "LOGNAME": "lab", "SHELL": "/bin/bash", "LANG": "ko_KR.UTF-8",
                "PATH": f"{home}/.local/bin:/usr/local/bin:/usr/bin:/bin",
                "XDG_RUNTIME_DIR": str(HL / "runtime"), "WAYLAND_DISPLAY": "demo-wl", "GDK_BACKEND": "wayland",
                "DBUS_SESSION_BUS_ADDRESS": (HL / "bus").read_text().strip(), "WEBKIT_FORCE_VBLANK_TIMER": "1",
                "AMUX_SOCKET": str(SOCK), "AMUX_SESSION_FILE": str(RUN / "session.json"),
                "AMUX_CHAT_LOG_DIR": str(RUN / "chat"), "AMUX_USAGE_FILE": str(RUN / "usage.json"),
                "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{API}", "HTTPS_PROXY": f"http://127.0.0.1:{API}",
                "NO_PROXY": "127.0.0.1,localhost", "DISABLE_AUTOUPDATER": "1", **more_env,
            },
        )
        for waited in range(5, LIMIT + 5, 5):
            if over.wait(5):
                break
            if waited == 25 and not heard:
                log("FAILED: the page has said nothing")
                break
        else:
            log("TIME IS UP")
        if not over.is_set():
            shot(f"timeout-{phase}")
    finally:
        for p in (app, vite):
            if p:
                end(p)


def main(phases):
    global shell, camera
    RUN.mkdir(parents=True, exist_ok=True)
    (RUN / "report.log").write_text("")
    if phases[0] in fresh:
        (RUN / "session.json").unlink(missing_ok=True)
        subprocess.run([sys.executable, HERE / "setup.py", LAB, *fresh[phases[0]]], check=True)
    ThreadingHTTPServer.daemon_threads = True
    server = ThreadingHTTPServer(("127.0.0.1", REPORT), Report)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    api = start("api", sys.executable, HERE / "mock_api.py", API, LAB)
    demo = REPO / "scripts/perf/demo"
    (HL / "bus").unlink(missing_ok=True)  # the last run's address
    desktop = start("desktop", "bash", demo / "headless.sh", HL, "1500x1000", "1")
    try:
        wait_for("the desktop", lambda: (HL / "bus").read_text().strip())
        bus = dbus.bus.BusConnection((HL / "bus").read_text().strip())
        wait_for("GNOME Shell", lambda: bus.name_has_owner("org.gnome.Shell.Screenshot"))
        shell = dbus.Interface(bus.get_object("org.gnome.Shell", "/org/gnome/Shell"), "org.gnome.Shell")
        camera = dbus.Interface(bus.get_object("org.gnome.Shell.Screenshot", "/org/gnome/Shell/Screenshot"), "org.gnome.Shell.Screenshot")
        shell.Eval("Main.layoutManager.panelBox.hide(); 'ok'")
        watcher = start("notify", "dbus-monitor", "--address", (HL / "bus").read_text().strip(), "type='method_call',interface='org.freedesktop.Notifications',member='Notify'")
        for phase in phases:
            run(phase)
        end(watcher)
    finally:
        end(api)
        subprocess.run(["bash", demo / "stop-headless.sh", HL, "--kill"], stdout=subprocess.DEVNULL)
        end(desktop)
        log("ended")


if __name__ == "__main__":
    if not sys.argv[1:]:
        raise SystemExit(__doc__)
    main(sys.argv[1:])
