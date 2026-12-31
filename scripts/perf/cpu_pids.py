# CPU of the given processes over a window, from /proc (no root needed).
# Usage: python3 -I cpu_pids.py <seconds> <pid> [<pid> ...]
import os
import sys
import time

TICK = os.sysconf("SC_CLK_TCK")


def used(pid):
    with open(f"/proc/{pid}/stat") as f:
        raw = f.read()
    comm = raw[raw.index("(") + 1 : raw.rindex(")")]
    rest = raw[raw.rindex(")") + 2 :].split()
    return comm, int(rest[11]) + int(rest[12])


secs = float(sys.argv[1])
pids = [int(p) for p in sys.argv[2:]]
a = {p: used(p) for p in pids}
time.sleep(secs)
for p in pids:
    comm, b = used(p)
    print(f"{(b - a[p][1]) / TICK / secs * 100:6.1f}%  {p:>7}  {comm}")
