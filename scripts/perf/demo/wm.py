"""Arrange the invisible GNOME Shell (scripts/perf/demo/headless.sh) through
org.gnome.Shell.Eval on its private bus (its --unsafe-mode; no other shell).
Positions and sizes are the shell's stage pixels (physical: twice the
logical size at scale 2).

  python3 -I scripts/perf/demo/wm.py <bus-file> clean          # no overview, no top bar
  python3 -I scripts/perf/demo/wm.py <bus-file> list           # title|x|y|w|h per window
  python3 -I scripts/perf/demo/wm.py <bus-file> place <title> <x> <y> <w> <h>
  python3 -I scripts/perf/demo/wm.py <bus-file> js <code>
"""
import json
import sys

import dbus

with open(sys.argv[1]) as f:
    bus = dbus.bus.BusConnection(f.read().strip())
shell = dbus.Interface(bus.get_object("org.gnome.Shell", "/org/gnome/Shell"), "org.gnome.Shell")


def ev(code: str) -> str:
    ok, out = shell.Eval(code)
    if not ok:
        sys.exit(f"Eval failed: {out}")
    return str(out)


WINDOWS = "global.get_window_actors().map(a => a.meta_window)"
cmd = sys.argv[2]
if cmd == "clean":
    print(ev("Main.overview.hide(); Main.layoutManager.panelBox.hide(); 'ok'"))
elif cmd == "list":
    print(
        json.loads(
            ev(
                WINDOWS
                + ".map(w => { const r = w.get_frame_rect(); "
                "return [w.get_title(), r.x, r.y, r.width, r.height].join('|'); }).join('\\n')"
            )
        )
    )
elif cmd == "place":
    title, x, y, w, h = sys.argv[3], *map(int, sys.argv[4:8])
    print(
        ev(
            f"(() => {{ const w = {WINDOWS}.find(w => w.get_title() === {json.dumps(title)}); "
            "if (!w) return 'none'; if (w.get_maximized()) w.unmaximize(3); "
            f"w.move_resize_frame(false, {x}, {y}, {w}, {h}); "
            "const r = w.get_frame_rect(); return [r.x, r.y, r.width, r.height].join(' '); })()"
        )
    )
elif cmd == "js":
    print(ev(sys.argv[3]))
else:
    sys.exit(__doc__)
