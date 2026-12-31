"""Record chosen windows (not the screen) to JPEG frames, through GNOME's
screen-cast portal: the person picks the windows in GNOME's own dialog, so
nothing else on the screen is ever captured.

  python3 -I scripts/perf/screencast.py <out-dir> [max-fps]

Each picked window becomes <out-dir>/stream<N>/<epoch-ns>.jpg, a frame per
change (the compositor only sends a window when it changes; at most max-fps,
default 10, thinned in Python; a repeat every second while nothing moves). <out-dir>/meta.json
lists the streams with their sizes once recording has started. SIGINT or
SIGTERM, or a file <out-dir>/STOP, ends it cleanly.

The portal's restore token is kept in scripts/perf/demo/restore_token: while
the same windows stay open, a later run may start without the dialog.
"""
import json
import os
import signal
import sys
import time

import dbus
import dbus.mainloop.glib
import gi

gi.require_version("Gst", "1.0")
from gi.repository import GLib, Gst  # noqa: E402
from PIL import Image  # noqa: E402

OUT = sys.argv[1]
FPS = int(sys.argv[2]) if len(sys.argv) > 2 else 10
TOKEN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "demo", "restore_token")
os.makedirs(OUT, exist_ok=True)

dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
Gst.init(None)
loop = GLib.MainLoop()
bus = dbus.SessionBus()
portal = bus.get_object("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop")
cast = dbus.Interface(portal, "org.freedesktop.portal.ScreenCast")
sender = bus.get_unique_name()[1:].replace(".", "_")
pipelines = []
session = None
counter = 0


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def request(method, args, options, then):
    """Call a portal method that answers through a Request object's Response."""
    global counter
    counter += 1
    token = f"amuxrec{os.getpid()}_{counter}"
    path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"

    def on_response(code, results):
        bus.remove_signal_receiver(on_response, "Response", "org.freedesktop.portal.Request", None, path)
        if code != 0:
            # 1: the person cancelled the dialog; 2: the portal failed.
            log(f"portal {method._method_name} refused or cancelled, code", int(code))
            loop.quit()
            return
        then(results)

    bus.add_signal_receiver(on_response, "Response", "org.freedesktop.portal.Request", None, path)
    options["handle_token"] = token
    method(*args, dbus.Dictionary(options, signature="sv"))


def created(results):
    global session
    session = results["session_handle"]
    options = {
        "types": dbus.UInt32(2),  # windows only
        "multiple": dbus.Boolean(True),
        "cursor_mode": dbus.UInt32(1),  # hidden
        "persist_mode": dbus.UInt32(2),  # until revoked: a restore token
    }
    if os.path.exists(TOKEN):
        with open(TOKEN) as f:
            options["restore_token"] = f.read().strip()
    request(cast.SelectSources, [session], options, selected)


def selected(_results):
    log("choose the amux windows in the GNOME dialog")
    request(cast.Start, [session, ""], {}, started)


def watch_bus(p, i):
    def on_message(_bus, msg):
        if msg.type == Gst.MessageType.ERROR:
            err, dbg = msg.parse_error()
            log(f"stream{i} ERROR", err.message, dbg)
        elif msg.type == Gst.MessageType.WARNING:
            err, dbg = msg.parse_warning()
            log(f"stream{i} WARNING", err.message, dbg)
        elif msg.type == Gst.MessageType.EOS:
            log(f"stream{i} EOS")

    b = p.get_bus()
    b.add_signal_watch()
    b.connect("message", on_message)


def started(results):
    streams = results.get("streams", [])
    if "restore_token" in results:
        with open(TOKEN, "w") as f:
            f.write(str(results["restore_token"]))
    fd = cast.OpenPipeWireRemote(session, dbus.Dictionary({}, signature="sv")).take()
    meta = []
    for i, (node, props) in enumerate(streams):
        size = [int(x) for x in props.get("size", (0, 0))]
        meta.append({"stream": i, "node": int(node), "size": size})
        d = os.path.join(OUT, f"stream{i}")
        os.makedirs(d, exist_ok=True)
        # No videorate (it asserts on PipeWire's buffers, which carry no
        # duration): frames are thinned here, at most FPS a second, and only
        # those are encoded. keepalive: the last frame again every second
        # while nothing moves, so the final state always lands.
        desc = (
            f"pipewiresrc fd={os.dup(fd)} path={int(node)} keepalive-time=1000 always-copy=true "
            f"! videoconvert ! video/x-raw,format=BGRx "
            f"! appsink name=sink emit-signals=true sync=false max-buffers=2 drop=true"
        )
        p = Gst.parse_launch(desc)
        sink = p.get_by_name("sink")

        def on_sample(s, d=d, i=i, st={"n": 0, "last": 0}):
            sample = s.emit("pull-sample")
            now = time.time_ns()
            if now - st["last"] < 1_000_000_000 // FPS:
                return Gst.FlowReturn.OK
            st["last"] = now
            caps = sample.get_caps().get_structure(0)
            w, h = caps.get_value("width"), caps.get_value("height")
            buf = sample.get_buffer()
            ok, info = buf.map(Gst.MapFlags.READ)
            if ok:
                stride = len(info.data) // h
                img = Image.frombuffer("RGB", (w, h), bytes(info.data), "raw", "BGRX", stride, 1)
                buf.unmap(info)
                img.save(os.path.join(d, f"{now}.jpg"), quality=90)
            if st["n"] == 0:
                log(f"stream{i} first frame", w, "x", h)
            st["n"] += 1
            return Gst.FlowReturn.OK

        sink.connect("new-sample", on_sample)
        watch_bus(p, i)
        p.set_state(Gst.State.PLAYING)
        pipelines.append(p)
    os.close(fd)
    with open(os.path.join(OUT, "meta.json"), "w") as f:
        json.dump({"started_ns": time.time_ns(), "fps": FPS, "streams": meta}, f)
    log("recording", meta)


def stop(*_):
    log("stopping")
    for p in pipelines:
        p.send_event(Gst.Event.new_eos())
    GLib.timeout_add(800, lambda: (loop.quit(), False)[1])
    return False


def watch_stop():
    if os.path.exists(os.path.join(OUT, "STOP")):
        stop()
        return False
    return True


GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, stop)
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, stop)
GLib.timeout_add(300, watch_stop)
request(cast.CreateSession, [], {"session_handle_token": f"amuxsess{os.getpid()}"}, created)
loop.run()
for p in pipelines:
    p.set_state(Gst.State.NULL)
log("done")
