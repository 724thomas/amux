"""Build one README GIF from a recorded clip and the driver's marks.

  python3 -I scripts/perf/demo/make-gif.py <run-dir> <clip> <out.gif> [options]
    --width 1280        output width (the 3200 x 1800 desktop scaled down)
    --work 6            speed of "work" time (Claude working, nothing to read)
    --typing 2          speed of "work" time while the files window types
    --target 30         longest GIF in seconds: idle work goes faster to fit
    --badge             a small "N배속" badge while sped up

Frames: <run>/rec/<clip>/<epoch-ns>.jpg, 3200 x 1864 (the top 64 px are the
headless shell's empty top bar and are cut); another stage with --stage and
--top (clip D: --stage 2560x1472 --top 32). Marks: the driver's lines in
<run>/collect.log (scripts/perf/demo-clips.ts); each mark's `seg` is how the
time up to the next mark plays: "live" at real speed, "work" sped up.
"""
import argparse
import bisect
import glob
import json
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageStat

ap = argparse.ArgumentParser()
ap.add_argument("run")
ap.add_argument("clip")
ap.add_argument("out")
ap.add_argument("--width", type=int, default=1280)
ap.add_argument("--work", type=float, default=6)
ap.add_argument("--typing", type=float, default=2)
ap.add_argument("--target", type=float, default=30)
ap.add_argument("--badge", action="store_true")
ap.add_argument("--files-x", type=int, default=1760, help="left edge of the files window (stage px), 0 = none")
ap.add_argument("--work-step", type=int, default=200, help="ms of GIF time per frame while sped up")
ap.add_argument("--colors", type=int, default=255)
ap.add_argument("--palette-from", default="", help="take the palette of this GIF (same take, same look) instead of making one")
ap.add_argument("--stage", default="3200x1864", help="recorded frame size, stage px")
ap.add_argument("--top", type=int, default=64, help="stage px of the shell's top bar (cut off)")
ap.add_argument(
    "--cut",
    action="append",
    default=[],
    help="leave a stretch out: '<mark>+<ms>..<mark>[+<ms>]', e.g. 'B boot+3000..B prompt' "
    "(the driver's fixed wait for Claude's screen, nothing moves then)",
)
ap.add_argument(
    "--speed",
    action="append",
    default=[],
    help="play a stretch at a set speed (the badge shows it): '<mark>[+<ms>]..<mark>[+<ms>]=<x>', "
    "e.g. 'D type..D sent=2' (a long prompt typed)",
)
ap.add_argument(
    "--redact-banner",
    default="",
    help="x range 'lo,hi' (1600-wide px) where terminal Claude's start banner may show: "
    "its account line after the model is covered",
)
args = ap.parse_args()

STEP = 100  # ms of GIF time per output frame at real speed
SW, SH = map(int, args.stage.split("x"))
TOP = args.top
DESK_H = SH - TOP
# Frames are decoded at the largest JPEG reduction (1/2, 1/4, ...) still as
# wide as the GIF (JPEG's own scaling, fast): 3200 x 1864 at half size,
# 1600 x 932, for a 1600-wide GIF.
RED = 1
while SW // (RED * 2) >= args.width:
    RED *= 2
DW, DH = SW // RED, SH // RED
CROP = (0, TOP // RED, DW, (TOP + DESK_H) // RED)

# ---- marks: segments of this clip ----
marks = []
with open(os.path.join(args.run, "collect.log"), encoding="utf-8") as f:
    for line in f:
        m = json.loads(line)
        if m.get("w") == "main" and str(m.get("msg", "")).startswith(args.clip + " "):
            marks.append(m)
marks.sort(key=lambda m: m["t"])
by = {m["msg"]: m for m in marks}
start = by[f"{args.clip} type"]["t"] - 1000
end = by[f"{args.clip} end"]["t"]
segs = [(start, by[f"{args.clip} type"]["t"], "live")]
seq = [m for m in marks if m.get("seg") and start <= m["t"] <= end]
for i, m in enumerate(seq):
    t1 = seq[i + 1]["t"] if i + 1 < len(seq) else end
    segs.append((m["t"], t1, m["seg"]))


def at_mark(spec):
    name, _, ms = spec.partition("+")
    return by[name.strip()]["t"] + (int(ms) if ms else 0)


cuts = [tuple(at_mark(s) for s in c.split("..")) for c in args.cut]
speeds = []
for _spec in args.speed:
    _range, _, _x = _spec.rpartition("=")
    speeds.append((*(at_mark(s) for s in _range.split("..")), float(_x)))


def speed_at(t):
    """The set speed of the stretch `t` falls in, or None."""
    for a, b, x in speeds:
        if a <= t < b:
            return x
    return None


def seg_at(t):
    for a, b, s in segs:
        if a <= t < b:
            return s
    return "live"


def cut_end(t):
    """The end of the cut that `t` falls in, or None."""
    for a, b in cuts:
        if a <= t < b:
            return b
    return None


# ---- frames ----
paths = sorted(glob.glob(os.path.join(args.run, "rec", args.clip, "*.jpg")))
times = [int(os.path.basename(p)[:-4]) // 1_000_000 for p in paths]
if not paths:
    raise SystemExit("no frames")


def frame_at(t):
    i = bisect.bisect_right(times, t) - 1
    return max(i, 0)


# ---- where the files window is typing: its pixels change ----
active = set()
if args.files_x:
    prev = None
    lo, hi = frame_at(start), frame_at(end)
    for i in range(lo, hi + 1):
        with Image.open(paths[i]) as im:
            im.draft("L", (SW // 8, SH // 8))  # an eighth: 400 x 233
            k = im.size[0] / SW
            box = (int(args.files_x * k), int((TOP + 100) * k), im.size[0], int((TOP + DESK_H) * k))
            small = im.convert("L").crop(box).resize((180, 210))
        if prev is not None:
            diff = ImageStat.Stat(ImageChops.difference(small, prev)).mean[0]
            if diff > 0.6:
                active.add(times[i])
        prev = small
act_sorted = sorted(active)


def typing_at(t):
    """The files window changed within the last 1.5 s or the next 0.5 s."""
    i = bisect.bisect_left(act_sorted, t - 1500)
    return i < len(act_sorted) and act_sorted[i] <= t + 500


# ---- timeline: GIF frame k shows the newest recorded frame at real time t ----
def build(work_speed):
    out = []
    t = start
    while t <= end:
        if cut_end(t) is not None:
            t = cut_end(t)
            continue
        s = seg_at(t)
        speed = speed_at(t)
        if speed is None:
            speed = 1 if s == "live" else (args.typing if typing_at(t) else work_speed)
        step = STEP if speed == 1 else args.work_step
        out.append((frame_at(t), step, speed))
        t += step * speed
    return out


work = args.work
timeline = build(work)
while sum(d for _, d, _ in timeline) / 1000 > args.target and work < 40:
    work += 1
    timeline = build(work)

# Merge repeats of the same recorded frame (and the same badge).
merged = []
for idx, dur, speed in timeline:
    if merged and merged[-1][0] == idx and merged[-1][2] == speed:
        merged[-1][1] += dur
    else:
        merged.append([idx, dur, speed])

# ---- render ----
H = round(args.width * DESK_H / SW)
font = None
if args.badge:
    # Noto Sans CJK KR Bold (face 1 of the collection): Hangul and ▶.
    font = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", max(12, args.width // 90), index=1)


cache = {}
redacted = {"frames": 0, "banners": 0, "partial": 0, "plan_rows": 0, "no_dot": 0}

# Claude Code's start banner (1600-wide px, measured on the recordings): an
# orange mascot about 45 px tall, text 95 px right of its left edge, 9 px
# cells (8.98), 18 px rows. The path is always the row level with the
# mascot's bottom; the rows above it depend on the terminal's width
# (rows counted from the mascot's top, as `row(k)` below):
#   wide (clip C):   0 "Claude Code v...",  1 "Sonnet ... effort · <program> · <plan>"
#   narrow (clip B): -1 "Claude Code v...", 0 "Sonnet ... effort · <program>", 1 "<plan>"
# The account's program and plan are covered.
CELL, LINE, TEXT_DX = 8.98, 18, 95


def ink(img, box):
    """Bright (text) pixels in a box."""
    return sum(img.crop(box).convert("L").point(lambda v: 255 if v > 80 else 0).histogram()[255:])


def lone_dot(img, tx, band, hi):
    """Where a cover starts on a row (one cell before its first lone "·"
    after the model), or None when the row has none."""
    for k in range(6, 70):
        x0 = tx + k * CELL
        if x0 + 2 * CELL > hi:
            break
        cell = lambda j: (round(x0 + j * CELL), band[0], round(x0 + (j + 1) * CELL), band[1])  # noqa: E731
        n = ink(img, cell(0))
        if 0 < n <= 14 and ink(img, cell(-1)) == 0 and ink(img, cell(1)) == 0:
            return round(x0 - CELL)
    return None


def redact_banner(img):
    """Cover the account text of every terminal Claude banner on screen:
    on the row with the model, from one cell before the first lone "·" for
    40 cells; in the narrow layout also the plan's own row below it."""
    lo, hi = map(int, args.redact_banner.split(","))
    region = img.crop((lo, 0, hi, img.height))
    r, g, b = region.split()
    orange = ImageChops.multiply(
        ImageChops.multiply(r.point(lambda v: 255 if v > 170 else 0), g.point(lambda v: 255 if 70 < v < 170 else 0)),
        ImageChops.multiply(
            b.point(lambda v: 255 if 40 < v < 140 else 0), ImageChops.subtract(r, g).point(lambda v: 255 if v > 50 else 0)
        ),
    )
    # Only solid blocks survive (the mascot), not orange text like the spinner.
    solid = orange.filter(ImageFilter.MinFilter(5))
    if not solid.getbbox():
        return
    rows = list(solid.resize((1, solid.height), Image.BOX).getdata())
    runs, y = [], 0
    while y < len(rows):
        if rows[y] > 0:
            y0 = y
            while y < len(rows) and rows[y] > 0:
                y += 1
            # A whole mascot leaves a 32-row solid part; a banner scrolling
            # off the top keeps only its lower rows, still worth covering.
            if y - y0 >= 8:
                runs.append((y0, y))
        y += 1
    d = ImageDraw.Draw(img)
    for y0, y1 in runs:
        bx = solid.crop((0, y0, solid.width, y1)).getbbox()
        if not bx:
            continue
        # The erosion took 2 px off each side (and the thin legs entirely:
        # the solid part ends 34 px below the mascot's top). The top comes
        # from that bottom edge: a banner scrolling up loses its top first.
        mx, top = lo + bx[0] - 2, y1 - 34
        tx = mx + TEXT_DX

        def row(k):
            return (top - 1 + LINE * k, top - 1 + LINE * (k + 1))

        def cover(x, k, cells):
            band = row(k)
            bg = img.getpixel((x + 2, max(0, band[0] + 2)))
            d.rectangle((x, band[0], min(hi, round(x + cells * CELL)), band[1]), fill=bg)

        dots = {k: lone_dot(img, tx, row(k), hi) for k in (0, 1)}
        for k, at in dots.items():
            if at is not None:
                # " · <program>" (and " · <plan>" in the wide layout): 36
                # cells and a margin, not past it (a subagent column may
                # stand right of the terminal).
                cover(at, k, 40)
        if dots[0] is not None and dots[1] is None:
            cover(round(tx - CELL), 1, 20)  # narrow: the plan on its own row
            redacted["plan_rows"] += 1
        if dots[0] is None and dots[1] is None:
            # No model row found: cover both rows after the title's place.
            redacted["no_dot"] += 1
            cover(round(tx - CELL), 0, 70)
            cover(round(tx - CELL), 1, 70)
        redacted["banners"] += 1
        redacted["partial"] += y1 - y0 < 28
    redacted["frames"] += 1


def base(idx):
    if idx not in cache:
        with Image.open(paths[idx]) as im:
            im.draft("RGB", (DW, DH))
            img = im.convert("RGB").crop(CROP)
        if args.redact_banner:
            redact_banner(img)
        cache[idx] = img.resize((args.width, H), Image.LANCZOS)
    return cache[idx]


def render(idx, speed):
    img = base(idx).copy()
    if font and speed > 1:
        d = ImageDraw.Draw(img, "RGBA")
        label = f"▶▶ {speed:g}배속"
        x0, y0, x1, y1 = d.textbbox((0, 0), label, font=font)
        pad = font.size // 2
        w, h = x1 - x0 + pad * 2, y1 - y0 + pad * 2
        x, y = args.width - w - pad * 2, H - h - pad * 2
        d.rounded_rectangle((x, y, x + w, y + h), radius=h // 2, fill=(12, 14, 22, 210), outline=(122, 162, 247, 255), width=2)
        d.text((x + pad - x0, y + pad - y0), label, font=font, fill=(230, 233, 242, 255))
    return img


# One palette for the whole GIF, from frames spread over it.
picks = [merged[i * (len(merged) - 1) // 11] for i in range(12)] if len(merged) > 12 else merged
mosaic = Image.new("RGB", (args.width, H * len(picks)))
for k, (idx, _, speed) in enumerate(picks):
    mosaic.paste(render(idx, speed), (0, H * k))
if args.palette_from:
    # At most `--colors` of them: a free index stays for the transparency
    # that the optimizer gives unchanged pixels.
    with Image.open(args.palette_from) as _src:
        pal = Image.new("P", (1, 1))
        pal.putpalette(_src.getpalette()[: 3 * args.colors])
    palette_method = "from " + os.path.basename(args.palette_from)
else:
    pal = mosaic.quantize(colors=args.colors, method=Image.Quantize.LIBIMAGEQUANT, dither=Image.Dither.NONE)
    palette_method = "libimagequant"
# libimagequant (2.18, through Pillow 10.2) sometimes answers some mosaics
# with ONE colour (seen on clip D at real speed, no badge): every frame would
# come out the same flat picture. Median cut then; a good palette stays as is.
if len(pal.getpalette()) // 3 < 16:
    pal = mosaic.quantize(colors=args.colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    palette_method = "mediancut"

frames = [render(idx, speed).quantize(palette=pal, dither=Image.Dither.NONE) for idx, _, speed in merged]
durations = [d for _, d, _ in merged]
frames[0].save(
    args.out,
    save_all=True,
    append_images=frames[1:],
    duration=durations,
    loop=0,
    disposal=1,
    # Each frame keeps only its changed box, and inside it the pixels that
    # did not change become transparent (a free palette index): a GIF of
    # text that changes in a few places at a time gets much smaller.
    optimize=True,
)
size = os.path.getsize(args.out)
print(
    json.dumps(
        {
            "out": args.out,
            "frames": len(frames),
            "seconds": round(sum(durations) / 1000, 1),
            "real_seconds": round((end - start) / 1000, 1),
            "work_speed": work,
            "typing_speed": args.typing,
            "typing_frames": len(active),
            "MB": round(size / 1e6, 2),
            "palette": palette_method,
            "redacted": redacted,
            "segs": [(round((a - start) / 1000, 1), round((b - start) / 1000, 1), s) for a, b, s in segs],
        },
        ensure_ascii=False,
    )
)
