"""Build an H.264 MP4 of a recorded clip at real speed (no speed-up), from
the same frames and marks as make-gif.py: the README scene GitHub plays as a
video (a GIF tops out at 50 fps, and at real speed it is far too big).

  python3 -I scripts/perf/demo/make-mp4.py <run-dir> <clip> <out.mp4> --from '<mark>[+ms]' --to '<mark>[+ms]'
      [--stage 1600x920] [--top 20] [--width 1600] [--quality 26] [--preset slow]

Every recorded picture goes in once, at the moment it was recorded (its file
name), and stays until the next one: the video's frame rate is the
recording's own (record.py writes a picture whenever the screen changed, up
to the refresh rate), not a fixed grid that would drop or repeat pictures.
The shell's top bar (--top stage px) is cut, and the rest scaled to --width.
--quality is x264's constant-quality value (lower is better and bigger).
"""
import argparse
import bisect
import glob
import json
import math
import os
import statistics

import gi

gi.require_version("Gst", "1.0")
from gi.repository import Gst  # noqa: E402
from PIL import Image  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("run")
ap.add_argument("clip")
ap.add_argument("out")
ap.add_argument("--from", dest="frm", required=True)
ap.add_argument("--to", required=True)
ap.add_argument("--stage", default="1600x920")
ap.add_argument("--top", type=int, default=20)
ap.add_argument("--width", type=int, default=1600)
ap.add_argument("--quality", type=int, default=26)
ap.add_argument("--preset", default="slow")
ap.add_argument("--x264", default="", help='more x264enc properties, e.g. "psy-tune=animation"')
ap.add_argument("--grid", type=int, default=0, help="pictures a second on an even beat (e.g. 60); 0: as recorded")
args = ap.parse_args()

SW, SH = map(int, args.stage.split("x"))
H = round(args.width * (SH - args.top) / SW) // 2 * 2  # even, for 4:2:0
by = {}
with open(os.path.join(args.run, "collect.log"), encoding="utf-8") as f:
    for line in f:
        m = json.loads(line)
        if m.get("w") == "main" and str(m.get("msg", "")).startswith(args.clip + " "):
            by[m["msg"]] = m


def at_mark(spec):
    name, _, ms = spec.partition("+")
    return by[name.strip()]["t"] + (int(ms) if ms else 0)


start, end = at_mark(args.frm), at_mark(args.to)
paths = sorted(glob.glob(os.path.join(args.run, "rec", args.clip, "*.jpg")))
times = [int(os.path.basename(p)[:-4]) / 1e6 for p in paths]  # ms, with fractions
# A file is named when it arrived, after scaling and JPEG (5 to 18 ms, uneven:
# a moving square's gaps read 14 to 28 ms by arrival, 16.7 to 25 by capture).
# record.py's pts.tsv gives each picture's capture time: arrival - delay.
tsv = os.path.join(args.run, "rec", args.clip, "pts.tsv")
timing = "arrival"
if os.path.exists(tsv):
    delay = {}
    with open(tsv) as f:
        for line in f:
            name, pts, now = line.split("\t")
            if 0 <= int(pts) <= int(now):
                delay[name] = (int(now) - int(pts)) / 1e6
    if len(delay) == len(paths):
        times = [t - delay[os.path.basename(p)[:-4]] for t, p in zip(times, paths)]
        order = sorted(range(len(paths)), key=times.__getitem__)
        paths, times = [paths[i] for i in order], [times[i] for i in order]
        timing = "capture"
first = max(bisect.bisect_right(times, start) - 1, 0)  # the picture on screen at `start`
picks = [first] + [i for i in range(first + 1, len(times)) if times[i] < end]
# shots: (ms from start, picture). Without --grid every recorded picture at
# its own time. With --grid N (a 120 Hz recording, up to ~110 pictures a
# second): every 1/N s the newest picture so far, a new shot only when it
# changed, so the video's pictures sit on an even N-a-second beat.
if args.grid:
    step = 1000 / args.grid
    shots, j = [], 0
    for k in range(math.ceil((end - start) / step)):
        while j + 1 < len(picks) and times[picks[j + 1]] - start <= k * step:
            j += 1
        if not shots or shots[-1][1] != picks[j]:
            shots.append((k * step, picks[j]))
else:
    shots = [(max(times[i], start) - start, i) for i in picks]

Gst.init(None)
pipe = Gst.parse_launch(
    f"appsrc name=src format=time caps=video/x-raw,format=RGB,width={args.width},height={H},framerate=60/1 "
    f"! videoconvert ! video/x-raw,format=I420 "
    f"! x264enc speed-preset={args.preset} pass=qual quantizer={args.quality} key-int-max=600 {args.x264} "
    f"! video/x-h264,profile=high ! mp4mux faststart=true ! filesink location={args.out}"
)
src = pipe.get_by_name("src")
pipe.set_state(Gst.State.PLAYING)
gaps, pushed = [], 0
HOLD = 100  # ms: a still picture is repeated this often (a 2 s first frame came out 2 s late)
for k, (t0, i) in enumerate(shots):
    t1 = shots[k + 1][0] if k + 1 < len(shots) else end - start
    with Image.open(paths[i]) as im:
        img = im.convert("RGB").crop((0, args.top, SW, SH))
    if img.width != args.width:
        img = img.resize((args.width, H), Image.LANCZOS)
    data = img.tobytes()
    gaps.append(t1 - t0)
    t = t0
    while t < t1:
        u = min(t + HOLD, t1)
        buf = Gst.Buffer.new_wrapped(data)
        buf.pts = buf.dts = int(t * Gst.MSECOND)
        buf.duration = max(1, int((u - t) * Gst.MSECOND))
        src.emit("push-buffer", buf)
        pushed += 1
        t = u
src.emit("end-of-stream")
msg = pipe.get_bus().timed_pop_filtered(Gst.CLOCK_TIME_NONE, Gst.MessageType.EOS | Gst.MessageType.ERROR)
pipe.set_state(Gst.State.NULL)
if msg.type == Gst.MessageType.ERROR:
    raise SystemExit(f"gstreamer: {msg.parse_error()[0].message}")
print(
    json.dumps(
        {
            "out": args.out,
            "recorded": len(picks),
            "frames": len(shots),
            "pushed": pushed,
            "grid": args.grid,
            "timing": timing,
            "seconds": round((end - start) / 1000, 1),
            "bytes": os.path.getsize(args.out),
            "quality": args.quality,
            "gap_ms_median": round(statistics.median(gaps), 1) if gaps else None,
        }
    )
)
