"""Decode an MP4 the way a player would and print its timing, to check what
make-mp4.py wrote (frame count, when the first picture shows, gaps, length).

  python3 -I scripts/perf/demo/check-mp4.py <file.mp4> [--grab 5,30.5,60 --grab-dir DIR]

Times are running times (after any edit list the demuxer applies), so
"first_ms" is when a player shows the first picture. --grab writes the
pictures shown at those seconds as JPEG files, for eyeballing.
"""
import argparse
import json
import os
import statistics

import gi

gi.require_version("Gst", "1.0")
gi.require_version("GstApp", "1.0")
from gi.repository import Gst  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("mp4")
ap.add_argument("--grab", default="")
ap.add_argument("--grab-dir", default="")
args = ap.parse_args()
grabs = sorted(float(s) * 1000 for s in args.grab.split(",") if s)

Gst.init(None)
pipe = Gst.parse_launch(
    f"filesrc location={args.mp4} ! qtdemux ! avdec_h264 ! videoconvert "
    "! video/x-raw,format=RGB ! appsink name=sink sync=false emit-signals=false max-buffers=8"
)
sink = pipe.get_by_name("sink")
pipe.set_state(Gst.State.PLAYING)
run_ms, raw_ms, size = [], [], None
pending = list(grabs)
last = None  # (running ms, sample) of the picture before the current one
while True:
    sample = sink.emit("pull-sample")
    if sample is None:
        break
    buf = sample.get_buffer()
    seg = sample.get_segment()
    rt = seg.to_running_time(Gst.Format.TIME, buf.pts) / Gst.MSECOND
    run_ms.append(rt)
    raw_ms.append(buf.pts / Gst.MSECOND)
    if size is None:
        s = sample.get_caps().get_structure(0)
        size = (s.get_value("width"), s.get_value("height"))
    while pending and last is not None and pending[0] < rt:
        # the picture shown at pending[0] is the previous one
        if args.grab_dir:
            from PIL import Image

            pb = last[1].get_buffer()
            ok, info = pb.map(Gst.MapFlags.READ)
            Image.frombytes("RGB", size, bytes(info.data)).save(
                os.path.join(args.grab_dir, f"at-{pending[0] / 1000:07.2f}s.jpg"), quality=90
            )
            pb.unmap(info)
        pending.pop(0)
    last = (rt, sample)
ok, dur = pipe.query_duration(Gst.Format.TIME)
pipe.set_state(Gst.State.NULL)
gaps = [b - a for a, b in zip(run_ms, run_ms[1:])]
q = statistics.quantiles(gaps, n=10) if len(gaps) > 10 else []
print(
    json.dumps(
        {
            "frames": len(run_ms),
            "size": size,
            "first_ms": round(run_ms[0], 1) if run_ms else None,
            "first_raw_ms": round(raw_ms[0], 1) if raw_ms else None,
            "last_ms": round(run_ms[-1], 1) if run_ms else None,
            "duration_ms": round(dur / Gst.MSECOND, 1) if ok else None,
            "gap_ms": {
                "median": round(statistics.median(gaps), 1) if gaps else None,
                "p10": round(q[0], 1) if q else None,
                "p90": round(q[-1], 1) if q else None,
                "max": round(max(gaps), 1) if gaps else None,
            },
            "grabbed": len(grabs) - len(pending) if args.grab_dir else 0,
        }
    )
)
