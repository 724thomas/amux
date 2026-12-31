"""Record the invisible GNOME Shell's monitor (scripts/perf/demo/headless.sh)
to JPEG frames, through Mutter's own screen-cast API on that shell's private
bus: no dialog, and only that virtual monitor is ever captured.

  python3 -I scripts/perf/demo/record.py <bus-file> <out-dir> [fps] [WxH [scale-method]]

Frames: <out-dir>/<epoch-ns>.jpg (WxH mode also <out-dir>/pts.tsv), the newest picture at most fps times a
second (default 10). Mutter sends a picture only when something changed;
nothing is written while nothing moves (the last frame simply stays). A
timer, not the arrival, decides when to write, so the final state of a burst
of changes is never dropped. Ends on SIGINT, SIGTERM or <out-dir>/STOP.

With WxH (clip D's real-time video, e.g. 1600x920): GStreamer scales
(scale-method, default lanczos) and JPEG-encodes every picture itself, and
each one is written the moment it arrives, named by that moment: up to the
monitor's refresh rate, no timer (Pillow could not keep up with 2560 x 1472
at 60 a second).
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

BUS_FILE, OUT = sys.argv[1], sys.argv[2]
FPS = int(sys.argv[3]) if len(sys.argv) > 3 else 10
SIZE = sys.argv[4] if len(sys.argv) > 4 else ""
METHOD = sys.argv[5] if len(sys.argv) > 5 else "lanczos"
os.makedirs(OUT, exist_ok=True)
PTS = open(os.path.join(OUT, "pts.tsv"), "a", buffering=1) if SIZE else None

dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
Gst.init(None)
loop = GLib.MainLoop()
with open(BUS_FILE) as f:
    bus = dbus.bus.BusConnection(f.read().strip())

NAME = "org.gnome.Mutter.ScreenCast"
cast = dbus.Interface(bus.get_object(NAME, "/org/gnome/Mutter/ScreenCast"), f"{NAME}")
session_path = cast.CreateSession(dbus.Dictionary({}, signature="sv"))
session = dbus.Interface(bus.get_object(NAME, session_path), f"{NAME}.Session")
stream_path = session.RecordMonitor("", dbus.Dictionary({"cursor-mode": dbus.UInt32(0)}, signature="sv"))
stream = bus.get_object(NAME, stream_path)

pipeline = None
latest = {"sample": None, "seq": 0, "written": 0, "n": 0}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def on_sample(sink):
    latest["sample"] = sink.emit("pull-sample")
    latest["seq"] += 1
    return Gst.FlowReturn.OK


def on_encoded(sink):
    """WxH mode: a JPEG GStreamer made, written as it comes. pts.tsv keeps,
    per file, the picture's own time and the pipeline's time on arrival
    (both running times, ns): their difference is how long scaling and
    encoding took, so the moment of capture can be told from the arrival."""
    sample = sink.emit("pull-sample")
    buf = sample.get_buffer()
    ok, info = buf.map(Gst.MapFlags.READ)
    if ok:
        name = time.time_ns()
        clock = pipeline.get_clock()
        now = clock.get_time() - pipeline.get_base_time() if clock else -1
        with open(os.path.join(OUT, f"{name}.jpg"), "wb") as f:
            f.write(info.data)
        buf.unmap(info)
        PTS.write(f"{name}\t{buf.pts}\t{now}\n")
        if latest["n"] == 0:
            log("first frame", SIZE, METHOD)
        latest["n"] += 1
    return Gst.FlowReturn.OK


def write_tick():
    """Write the newest picture if it is newer than the last one written."""
    if latest["seq"] == latest["written"] or latest["sample"] is None:
        return True
    latest["written"] = latest["seq"]
    sample = latest["sample"]
    caps = sample.get_caps().get_structure(0)
    w, h = caps.get_value("width"), caps.get_value("height")
    buf = sample.get_buffer()
    ok, info = buf.map(Gst.MapFlags.READ)
    if not ok:
        return True
    stride = len(info.data) // h
    img = Image.frombuffer("RGB", (w, h), bytes(info.data), "raw", "BGRX", stride, 1)
    buf.unmap(info)
    img.save(os.path.join(OUT, f"{time.time_ns()}.jpg"), quality=92)
    if latest["n"] == 0:
        log("first frame", w, "x", h)
    latest["n"] += 1
    return True


def on_bus(_bus, msg):
    if msg.type == Gst.MessageType.ERROR:
        err, dbg = msg.parse_error()
        log("ERROR", err.message, dbg)
    elif msg.type == Gst.MessageType.WARNING:
        err, dbg = msg.parse_warning()
        log("WARNING", err.message)


def on_stream(node_id):
    global pipeline
    log("stream node", int(node_id))
    if SIZE:
        w, h = SIZE.split("x")
        pipeline = Gst.parse_launch(
            f"pipewiresrc path={int(node_id)} always-copy=true "
            f"! videoconvert n-threads=4 ! videoscale method={METHOD} n-threads=4 ! video/x-raw,width={w},height={h} "
            # queue: JPEG in a thread of its own (a 120 Hz monitor sends up to ~110 a second)
            "! videoconvert n-threads=4 ! video/x-raw,format=I420 "
            "! queue max-size-buffers=32 max-size-bytes=0 max-size-time=0 ! jpegenc quality=92 "
            "! appsink name=sink emit-signals=true sync=false max-buffers=16 drop=true"
        )
        pipeline.get_by_name("sink").connect("new-sample", on_encoded)
    else:
        pipeline = Gst.parse_launch(
            f"pipewiresrc path={int(node_id)} always-copy=true "
            "! videoconvert ! video/x-raw,format=BGRx "
            "! appsink name=sink emit-signals=true sync=false max-buffers=2 drop=true"
        )
        pipeline.get_by_name("sink").connect("new-sample", on_sample)
    b = pipeline.get_bus()
    b.add_signal_watch()
    b.connect("message", on_bus)
    pipeline.set_state(Gst.State.PLAYING)
    with open(os.path.join(OUT, "meta.json"), "w") as f:
        json.dump({"started_ns": time.time_ns(), "fps": FPS, "node": int(node_id), "size": SIZE, "method": METHOD if SIZE else ""}, f)
    log("recording")


def stop(*_):
    log("stopping", latest["n"], "frames")
    write_tick()
    try:
        session.Stop()
    except dbus.DBusException:
        pass
    loop.quit()
    return False


def watch_stop():
    if os.path.exists(os.path.join(OUT, "STOP")):
        stop()
        return False
    return True


stream.connect_to_signal("PipeWireStreamAdded", on_stream, dbus_interface=f"{NAME}.Stream")
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, stop)
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, stop)
GLib.timeout_add(300, watch_stop)
if not SIZE:
    GLib.timeout_add(1000 // FPS, write_tick)
session.Start()
loop.run()
if pipeline is not None:
    pipeline.set_state(Gst.State.NULL)
log("done")
