"""Shoot the README demo clips one by one: for each clip, wait until the
driver (scripts/perf/demo-clips.ts) says "<clip> ready", place the windows
for it on the invisible GNOME Shell, start scripts/perf/demo/record.py, tell
the driver to go (<run>/go-<clip>), and stop recording at "<clip> end".

  python3 -I scripts/perf/demo/shoot.py <headless-dir> <run-dir> <clips, e.g. A,B,C> [--hold]

Frames land in <run>/rec/<clip>/. Progress goes to stdout. A clip that does
not end in time, or a driver error, stops the shoot (the frames so far stay).
--hold: after placing the windows, wait for the file <run>/proceed-<clip>
before recording (to check the layout first; nothing is spent until then).
"""
import json
import os
import subprocess
import sys
import time

import dbus

HL, RUN, CLIPS = sys.argv[1], sys.argv[2], sys.argv[3].split(",")
HOLD = "--hold" in sys.argv[4:]
BUS = os.path.join(HL, "bus")
LOG = os.path.join(RUN, "collect.log")
HERE = os.path.dirname(os.path.abspath(__file__))

# Stage pixels (scale 2). The shell's top bar keeps y < 64 for itself; the
# GIF is cut from y = 64 down, 3200 x 1800 (a 1600 x 900 desktop).
MAIN, FILES = "amux", "amux 파일 보기"
LAYOUTS = {
    "A": {MAIN: (0, 64, 1760, 1800), FILES: (1760, 64, 1440, 1800)},
    "B": {MAIN: (0, 64, 1760, 1800), FILES: (1760, 64, 1440, 1800)},
    "C": {MAIN: (0, 64, 3200, 1800)},
    # Scale 1 (headless.sh ... 2560x1472 1): stage pixels are CSS pixels, the
    # top bar keeps y < 32; the files window is wide enough for 5 columns.
    "D": {MAIN: (0, 32, 700, 1440), FILES: (700, 32, 1860, 1440)},
}
TIMEOUT = {"A": 900, "B": 1200, "C": 1200, "D": 1800}
# record.py arguments after the output folder. D is a real-time video: up
# to 60 pictures a second, scaled (lanczos) and JPEG-encoded by GStreamer to
# 1600 x 920 (the stage at 0.625; measured 54 a second on a moving square).
RECORD = {"D": ["60", "1600x920", "lanczos"]}

with open(BUS) as f:
    bus = dbus.bus.BusConnection(f.read().strip())
shell = dbus.Interface(bus.get_object("org.gnome.Shell", "/org/gnome/Shell"), "org.gnome.Shell")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def place(layout):
    """Put each window of the layout where it belongs (a no-op when it is)."""
    for title, (x, y, w, h) in layout.items():
        ok, out = shell.Eval(
            "(() => { const w = global.get_window_actors().map(a => a.meta_window)"
            f".find(w => w.get_title() === {json.dumps(title)}); if (!w) return 'none'; "
            "const r = w.get_frame_rect(); "
            f"if (r.x === {x} && r.y === {y} && r.width === {w} && r.height === {h}) return 'same'; "
            f"if (w.get_maximized()) w.unmaximize(3); w.move_resize_frame(false, {x}, {y}, {w}, {h}); "
            "w.raise(); return 'moved'; })()"
        )
        if not ok or json.loads(str(out)) not in ("same", "moved"):
            log("place", title, ok, out)


def marks():
    if not os.path.exists(LOG):
        return []
    with open(LOG, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def wait_mark(msg, seconds, keep=None):
    end = time.time() + seconds
    while time.time() < end:
        for m in marks():
            if m.get("msg") == msg:
                return m
            if m.get("msg") == "error":
                log("driver error", m.get("data"))
        if keep:
            place(keep)
        time.sleep(0.5)
    return None


for clip in CLIPS:
    log(clip, "waiting for ready")
    if not wait_mark(f"{clip} ready", 900):
        sys.exit(f"{clip}: never ready")
    layout = LAYOUTS[clip]
    place(layout)
    time.sleep(1.5)
    place(layout)
    if HOLD:
        log(clip, "placed; holding for", os.path.join(RUN, f"proceed-{clip}"))
        while not os.path.exists(os.path.join(RUN, f"proceed-{clip}")):
            place(layout)
            time.sleep(0.5)
    out = os.path.join(RUN, "rec", clip)
    os.makedirs(out, exist_ok=True)
    rec = subprocess.Popen(
        [sys.executable, "-I", os.path.join(HERE, "record.py"), BUS, out, *RECORD.get(clip, ["10"])],
        stdout=open(os.path.join(RUN, f"record-{clip}.out"), "w"),
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    time.sleep(2.5)
    log(clip, "recording, go")
    open(os.path.join(RUN, f"go-{clip}"), "w").close()
    done = wait_mark(f"{clip} end", TIMEOUT[clip], keep=layout)
    open(os.path.join(out, "STOP"), "w").close()
    rec.wait(timeout=30)
    n = len([f for f in os.listdir(out) if f.endswith(".jpg")])
    log(clip, "end" if done else "TIMED OUT", n, "frames")
    if not done:
        sys.exit(1)
log("all done")
