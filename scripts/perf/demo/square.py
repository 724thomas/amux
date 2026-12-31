"""Move a red square across the invisible GNOME Shell (headless.sh) for a few
seconds, one step every 16 ms: something that changes every refresh, to
measure what record.py gets out of a screen that is always moving.

  python3 -I scripts/perf/demo/square.py <bus-file> [steps] [ms per step, default 16]
"""
import sys

import dbus

with open(sys.argv[1]) as f:
    bus = dbus.bus.BusConnection(f.read().strip())
steps = int(sys.argv[2]) if len(sys.argv) > 2 else 200
every = int(sys.argv[3]) if len(sys.argv) > 3 else 16
shell = dbus.Interface(bus.get_object("org.gnome.Shell", "/org/gnome/Shell"), "org.gnome.Shell")
ok, out = shell.Eval(
    "(() => { const St = imports.gi.St; const G = imports.gi.GLib; "
    "const w = new St.Widget({ style: 'background-color: #cc3333;', width: 500, height: 500, x: 0, y: 300 }); "
    "global.stage.add_child(w); let n = 0; "
    f"G.timeout_add(G.PRIORITY_DEFAULT, {every}, () => {{ w.x += 4; if (++n < {steps}) return G.SOURCE_CONTINUE; "
    "w.destroy(); return G.SOURCE_REMOVE; }); return 'ok'; })()"
)
print(ok, out)
