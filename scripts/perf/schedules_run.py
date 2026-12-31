"""Scheduled runs ("예약") end to end, in an amux of its own.

usage: schedules_run.py [PHASE...]     those of one line below in one call
  sched            (default) on time, only when the output is another one; the
                   clock set right
  sched2           a run that asks, what cannot run, a limit and an error
  sched3           runs that are ended, changed or deleted, the home folder; the
                   page loaded again in the middle of one
  sched4 sched5    what becomes of the tabs; then amux closed in the middle of
                   a run, and started again
  sched6           the limit and the error without the hook for them
  sched7           the same without any hook
  sched8           subagents and commands in the background
  schedui schedui2 schedui3    how it looks (scripts/perf/e2e-schedules-ui.ts)

The phases are in scripts/perf/e2e-schedules.ts; everything else is
accounts/run.py's: read its first lines for what is started, where the report
and the pictures go, and how the app has to be built.
"""
import json
import os
import re
import signal
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).absolute().parent / "accounts"))
import run  # noqa: E402

run.fresh.update({phase: ["signed"] for phase in ("sched", "sched2", "sched3", "sched4", "sched6", "sched7", "sched8", "schedui")})
SAVED = run.LAB / "home/.config/amux/schedules.json"


def lines(file):
    return [json.loads(line) for line in file.read_text().splitlines()] if file.exists() else []


def used(_):
    """How often Claude was started (not only to ask who is signed in), and how
    often the API was asked."""
    starts = [s for s in lines(run.LAB / "starts.log") if "status" not in s["args"]]
    return json.dumps([len(starts), sum("post" in r for r in lines(run.LAB / "log.jsonl"))])


def said(pane):
    """What went to the last Claude of a pane's chat ("in") and came from it
    ("out"), as [direction, line] each."""
    files = (run.RUN / "chat").glob(f"chat-p-{pane.replace('-', '')[:6]}-*.jsonl")
    last = max(files, key=lambda f: int(f.stem.rsplit("-", 1)[1]))
    return json.dumps([[entry["dir"], entry["line"]] for entry in lines(last)])


def notifications(_):
    """[title, body] of each so far. GNOME hands every one on to its shell,
    which the monitor hears as another."""
    calls = (run.RUN / "notify.log").read_text().split("method call")[1:]
    own = [c for c in calls if "member=Notify\n" in c and "x-shell-sender" not in c]
    return json.dumps([re.findall(r'^   string "(.*?)"$', c, re.M | re.S)[2:4] for c in own])


def put(data):
    (run.LAB / data["file"]).write_text(data["text"])


def usage(data):
    """The own login's numbers, as amux's poller writes them."""
    (run.RUN / "usage.json").write_text(json.dumps(data))


def saved(_):
    return json.dumps([oct(SAVED.stat().st_mode & 0o777), json.loads(SAVED.read_text())])


def arrangement(_):
    """The workspaces and their tabs, by name, as the last amux saved them."""
    session = json.loads((run.RUN / "session.json").read_text())
    return json.dumps([[w["name"], [t["name"] for t in w["tabs"]]] for w in session["workspaces"]])


def in_shell(code):
    ok, out = run.shell.Eval(code)
    if not ok:
        raise RuntimeError(out)
    return out


def keyboard(_):
    """Without one, no window on this desktop ever has the focus."""
    in_shell("""
        const {Clutter} = imports.gi;
        const backend = global.stage.context?.get_backend() ?? Clutter.get_default_backend();  // before GNOME 48
        global.keyboard ??= backend.get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        Main.overview.hide();
        global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'amux').activate(global.get_current_time());
        'ok'""")


def type_on(text):
    """Somebody types `text` over and over, a key every 90 ms, into whatever
    has the focus; "" ends it."""
    in_shell(f"""
        const {{Clutter, GLib}} = imports.gi;
        global.typing = {json.dumps(text)};
        if (global.typing) {{
            global.typed = 0;
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 90, () => {{
                if (!global.typing) return false;
                const key = global.typing.charCodeAt(global.typed++ % global.typing.length);
                for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
                    global.keyboard.notify_keyval(GLib.get_monotonic_time(), key, state);
                return true;
            }});
        }}
        'ok'""")


def typed(_):
    """How many keys that were so far."""
    return in_shell("global.typed")


KEYS = {
    "Tab": 0xFF09, "Enter": 0xFF0D, "Esc": 0xFF1B, "Home": 0xFF50, "Up": 0xFF52, "Down": 0xFF54, "End": 0xFF57,
    "Ctrl": 0xFFE3, "Shift": 0xFFE1,
}


def keys(wanted):
    """These keys one after the other: characters, or names like "<Tab>" and
    "<Ctrl+Shift+p>"."""
    keyboard(None)
    time.sleep(0.3)
    for key in wanted:
        chord = [KEYS.get(k) or ord(k) for k in (key[1:-1].split("+") if len(key) > 1 else [key])]
        presses = [[k, 1] for k in chord] + [[k, 0] for k in reversed(chord)]
        in_shell(f"for (const [key, down] of {presses}) global.keyboard.notify_keyval(imports.gi.GLib.get_monotonic_time(), key, down); 'ok'")
        time.sleep(0.05)
    return "ok"


def signal_claude(args):
    """SIGKILL: the Claude of a pane's chat is gone all of a sudden. SIGSTOP: it
    reads nothing until SIGCONT."""
    pane, what = args
    for p in Path("/proc").glob("[0-9]*"):
        try:
            its = f"AMUX_PANE_ID={pane}".encode() in (p / "environ").read_bytes().split(b"\0")
            if its and b"stream-json" in (p / "cmdline").read_bytes():
                os.kill(int(p.name), getattr(signal, what))
        except OSError:
            pass


def sign_b_out(_):
    (run.LIST.parent / "b0b0b0b0/.credentials.json").unlink()


run.extra.update({
    "used": used, "said": said, "notifications": notifications, "put": put, "usage": usage, "saved": saved, "arrangement": arrangement,
    "keyboard": keyboard, "type": type_on, "typed": typed, "keys": keys, "signal claude": signal_claude, "sign B out": sign_b_out,
})

phase_of_run = run.run


def phase(name):
    file = run.LAB / "home/.claude/settings.json"
    if name in ("sched6", "sched7", "sched8"):
        settings = json.loads(file.read_text())
        if name == "sched8":
            # A subagent does not get to ask before the turn that sent it is over.
            settings["hooks"]["PreToolUse"] = [{"matcher": "Write", "hooks": [{"type": "command", "command": "sleep 2"}]}]
        else:
            # As where amux's hooks were installed before there was this one, or
            # never were.
            del settings["hooks"]["StopFailure"]
        if name == "sched7":
            del settings["hooks"]
        file.write_text(json.dumps(settings))
    if name == "sched5":
        # As if amux had been closed for days: due 2 hours and 40 minutes ago
        # last, and 3 and 5 times since.
        file, now = json.loads(SAVED.read_text()), time.time()
        jobs = {job["name"]: job for job in file["jobs"]}
        day, hour = time.localtime(now - 2 * 3600), time.localtime(now - 40 * 60)
        jobs["날마다"] |= {"when": {"every": "day", "hour": day.tm_hour, "minute": day.tm_min}, "handled": (now - 72 * 3600) * 1000}
        jobs["시간마다"] |= {"when": {"every": "hour", "minute": hour.tm_min}, "handled": (now - 5 * 3600) * 1000}
        SAVED.write_text(json.dumps(file))
    phase_of_run(name)


run.run = phase

if __name__ == "__main__":
    run.main(sys.argv[1:] or ["sched"])
