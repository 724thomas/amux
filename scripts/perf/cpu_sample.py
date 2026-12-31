# CPU per process over a window, from /proc (no root needed). For amux it
# also counts what it spent on children that already exited (git runs and
# the like: the cutime/cstime of amux-app and of its WebKit process), and
# how many processes appeared under amux during the window (sampled every
# 0.2 s, so very short ones can be missed; the children's time is exact).
# Usage: python3 -I cpu_sample.py <seconds>
import os
import sys
import time

TICK = os.sysconf("SC_CLK_TCK")


def stat(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            raw = f.read()
    except OSError:
        return None
    comm = raw[raw.index("(") + 1 : raw.rindex(")")]
    rest = raw[raw.rindex(")") + 2 :].split()
    # rest[0] = state, rest[1] = ppid, utime=rest[11], stime=rest[12], cutime=rest[13], cstime=rest[14]
    return comm, int(rest[1]), int(rest[11]) + int(rest[12]), int(rest[13]) + int(rest[14])


def snapshot():
    out = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            s = stat(int(d))
            if s:
                out[int(d)] = s
    return out


def under(pid, snap, root):
    seen = 0
    while pid in snap and seen < 64:
        if pid == root:
            return True
        pid = snap[pid][1]
        seen += 1
    return False


secs = float(sys.argv[1]) if len(sys.argv) > 1 else 30
a = snapshot()
amux = [p for p, s in a.items() if s[0] == "amux-app"]
root = amux[0] if amux else -1
born = {}
end = time.time() + secs
while time.time() < end:
    time.sleep(0.2)
    for p, s in snapshot().items():
        if p not in a and p not in born and under(p, {**a, **{p: s}}, root):
            born[p] = s[0]
b = snapshot()

rows = []
for p, sb in b.items():
    sa = a.get(p)
    used = sb[2] - (sa[2] if sa and sa[0] == sb[0] else 0)
    if used > 0:
        rows.append((used / TICK / secs * 100, p, sb[0], under(p, b, root)))
rows.sort(reverse=True)
print(f"window {secs:.0f}s, amux-app pid {root}")
for pct, p, comm, mine in rows[:20]:
    print(f"{pct:6.1f}%  {p:>7}  {'[amux]' if mine else '      '} {comm}")
amux_total = sum(r[0] for r in rows if r[3])
print(f"amux and everything under it (still running): {amux_total:.1f}%")
for p in [root] + [q for q, s in b.items() if s[0].startswith("WebKit") and under(q, b, root)]:
    if p in a and p in b:
        dc = b[p][3] - a[p][3]
        print(f"exited children of {b[p][0]} ({p}): {dc / TICK / secs * 100:.1f}%")
counts = {}
for c in born.values():
    counts[c] = counts.get(c, 0) + 1
print("processes started under amux:", dict(sorted(counts.items(), key=lambda x: -x[1])) or "none")
