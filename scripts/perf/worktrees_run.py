"""The work folder list ("작업 폴더") end to end, in an amux of its own.

usage: worktrees_run.py [PHASE...]     trees (default), trees2, trees3
       worktrees_run.py trees4         on its own: this amux finds no git

The phases are in scripts/perf/e2e-worktrees.ts; everything else is
accounts/run.py's: read its first lines for what is started, where the report
and the pictures go, and how the app has to be built.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).absolute().parent / "accounts"))
import run  # noqa: E402

for phase in ("trees", "trees2", "trees3", "trees4"):
    run.fresh[phase] = ["signed"]

KEYS = {"Tab": 0xFF09, "Return": 0xFF0D, "Escape": 0xFF1B, "Down": 0xFF54, "space": 0x20, "shift": 0xFFE1, "ctrl": 0xFFE3}


def desktop(code):
    """Run this in the shell of the hidden desktop, which has all input devices."""
    ok, out = run.shell.Eval(
        "(() => { const { Clutter, GLib } = imports.gi, now = GLib.get_monotonic_time(), seat = Clutter.get_default_backend().get_default_seat();"
        f"{code} }})()"
    )
    if not ok:
        run.log("harness error", f"{code}: {out}")


def stroke(key, state):
    desktop(
        "global.labKeys ??= seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);"
        f"global.labKeys.notify_keyval(now, {KEYS.get(key) or ord(key)}, Clutter.KeyState.{state});"
    )


def keys(what):
    """Keys as the person's keyboard would send them, which a KeyboardEvent made
    in the page is not (it presses no button and moves no focus):
    "Tab shift+Tab Return", or "Return:1500" to hold it down that many ms."""
    for one in what.split():
        combo, _, held = one.partition(":")
        down = combo.split("+")
        for key in down:
            stroke(key, "PRESSED")
        time.sleep(int(held or 40) / 1000)
        for key in reversed(down):
            stroke(key, "RELEASED")
        time.sleep(0.08)


def click(at):
    """The mouse's left button at x, y of the page, which is `high` pixels high:
    a click made in the page is not the mouse's to WebKitGTK."""
    x, y, high = at
    for off in (5, 0):  # on its way there: the page has to see it come
        desktop(
            "global.labMouse ??= seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);"
            "const r = global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'amux').get_frame_rect();"
            f"global.labMouse.notify_absolute_motion(now, r.x + {x + off}, r.y + r.height - {high} + {y});"
        )
        time.sleep(0.2)
    for state in ("PRESSED", "RELEASED"):
        desktop(f"global.labMouse.notify_button(now, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.{state});")
        time.sleep(0.1)


def size(wide, high):
    """The window at another size (as it was: 1480 940)."""
    run.shell.Eval(
        "(() => { const w = global.get_window_actors().map(a => a.meta_window).find(w => w.get_title() === 'amux');"
        f"if (w.get_maximized()) w.unmaximize(3); w.move_resize_frame(false, 0, 0, {wide}, {high}); }})()"
    )
    time.sleep(0.5)


# ---- real repositories, under the lab's HOME ----

HOME = run.LAB / "home"
SHOP, ALONE = HOME / "projects/shop", HOME / "projects/it's 혼자"


def git(where, *args):
    """git with nobody's settings, that never finds amux's own repository (the
    lab is inside it), long ago: an hour's quiet is what lets a folder go."""
    who = {"NAME": "lab", "EMAIL": "lab@example.com", "DATE": "2026-10-01 10:00:00 +0900"}
    env = {
        "HOME": str(HOME), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8",
        "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null", "GIT_CEILING_DIRECTORIES": str(run.LAB),
        **{f"GIT_{role}_{k}": v for role in ("AUTHOR", "COMMITTER") for k, v in who.items()},
    }
    r = subprocess.run(["git", "-C", str(where), *map(str, args)], env=env, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else f"FAILED {r.stdout}{r.stderr}".strip()


def must(where, *args):
    out = git(where, *args)
    if out.startswith("FAILED"):
        raise RuntimeError(f"{where}: git {args}: {out}")


def put(path, text="x\n"):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def commit(where, name, text="x\n"):
    put(where / name, text)
    must(where, "add", "-A")
    must(where, "commit", "-m", name)


def tree(of, name):
    """A work folder on a branch of its own, `feat/<name>`."""
    path = of / ".worktrees" / name
    must(of, "worktree", "add", "-b", f"feat/{path.name}", path)
    return path


def quiet(path, day):
    """Nobody has touched anything in it since that day."""
    then = time.mktime(time.strptime(f"2026-{day} 10:00", "%Y-%m-%d %H:%M"))
    own = Path(git(path, "rev-parse", "--absolute-git-dir"))
    for p in (own / "HEAD", own / "COMMIT_EDITMSG", own / "ORIG_HEAD", *path.rglob("*"), path):
        if p.exists():
            os.utime(p, (then, then))


def repository(path, branch):
    path.mkdir(parents=True)
    must(path, "init", "-b", branch)
    put(path / ".gitignore", "node_modules/\ntarget/\n.env*\n.worktrees/\n")
    commit(path, "src/app.ts")


def make(_):
    """One of every kind: `shop` with a server, `it's 혼자` without, and a
    `plain` one with no work folders, which the list leaves out."""
    remote = run.LAB / "remotes/shop.git"
    remote.mkdir(parents=True)
    must(remote, "init", "--bare", "-b", "develop")
    repository(SHOP, "develop")
    must(SHOP, "remote", "add", "origin", remote)
    must(SHOP, "push", "origin", "develop:main")

    login, perf, named = tree(SHOP, "login"), tree(SHOP, "perf"), HOME / "projects/shop 작업/it's 새 화면"
    must(SHOP, "worktree", "add", "-b", "feat/새-화면", named)
    for path, branch in ((login, "feat/login"), (perf, "feat/perf"), (named, "feat/새-화면")):
        commit(path, f"src/{branch[5:]}.ts")
        must(SHOP, "merge", "--no-ff", "--no-edit", branch)
    # A store shared by hard links: only what is in the folder alone comes back.
    put(HOME / "store/shared.bin", "s" * 5_000_000)
    put(login / "node_modules/own.bin", "o" * 3_000_000)
    os.link(HOME / "store/shared.bin", login / "node_modules/shared.bin")
    os.link(login / "node_modules/own.bin", login / "node_modules/own again.bin")
    (HOME / "way to login").symlink_to(login)
    for name, size in ((".env", 40), ("target/perf/run.py", 2000), ("target/perf/clip.mp4", 2_000_000), ("target/debug/app", 7_000_000), ("node_modules/a/index.js", 300)):
        put(perf / name, "p" * size)

    squash = tree(SHOP, "squash")
    commit(squash, "src/one.ts")
    commit(squash, "src/two.ts")
    must(SHOP, "merge", "--squash", "feat/squash")
    must(SHOP, "commit", "-m", "squash")

    rebasing = tree(SHOP, "rebasing")
    commit(rebasing, "src/app.ts", "theirs\n")
    commit(SHOP, "src/app.ts", "ours\n")
    must(SHOP, "push", "-u", "origin", "develop")
    git(rebasing, "rebase", "develop")  # stops at the conflict

    pushed = tree(SHOP, "pushed")
    commit(pushed, "src/pushed.ts")
    must(pushed, "push", "origin", "feat/pushed")
    for n in range(40):
        (pushed / f"node_modules/{n}").mkdir(parents=True)
        for m in range(1000):
            (pushed / f"node_modules/{n}/{m}.js").write_text("x")

    dirty = tree(SHOP, "dirty")
    commit(dirty, "src/dirty.ts")
    put(dirty / "src/app.ts", "changed\n")
    put(dirty / "notes.md")
    ahead = tree(SHOP, "ahead")
    for n in range(3):
        commit(ahead, f"src/ahead{n}.ts")
    detached, left = SHOP / ".worktrees/detached", SHOP / ".worktrees/left"
    for path in (detached, left):
        must(SHOP, "worktree", "add", "--detach", path)
    for n in range(2):
        commit(left, f"src/left{n}.ts")
    must(left, "checkout", "--detach", "develop")
    usb, agent = tree(SHOP, "usb"), tree(SHOP, "agent")
    commit(agent, "src/agent.ts")
    put(agent / "notes.md")
    must(SHOP, "worktree", "lock", "--reason", "외장 디스크에 있음", usb)
    must(SHOP, "worktree", "lock", "--reason", "늘 남겨 둠", agent)
    outer = tree(SHOP, "outer")
    inner = tree(SHOP, "outer/.worktrees/inner")
    terminal = tree(SHOP, "terminal")
    commit(terminal, "src/terminal.ts")
    theirs = tree(SHOP, "theirs")
    repository(theirs / "node_modules/theirs", "main")
    tree(SHOP, "fresh")
    shutil.rmtree(tree(SHOP, "gone"))

    repository(ALONE, "main")
    done, wip = tree(ALONE, "done"), tree(ALONE, "wip")
    commit(wip, "src/wip.ts")
    repository(HOME / "projects/plain", "main")

    folders = [login, squash, named, pushed, detached, perf, dirty, ahead, usb, agent, inner, outer, terminal, rebasing, done, wip, theirs, left]
    for n, path in reversed([*enumerate(folders, 1)]):  # `outer` before what is in it
        quiet(path, f"11-{n:02}")
    # The app's git: a removal takes as long as it does for a very big folder
    # while there is a file called `slow`.
    put(HOME / ".local/bin/git", '#!/bin/sh\n[ -e "$HOME/slow" ] && case " $* " in *" worktree remove "*) sleep 12;; esac\nexec /usr/bin/git "$@"\n')
    (HOME / ".local/bin/git").chmod(0o755)
    return json.dumps({"home": str(HOME), "shop": str(SHOP), "alone": str(ALONE), "named": str(named)})


def disk(path):
    """What the disk gets back when it goes: each file once, those with another
    link outside not at all."""
    files, links = {}, Counter()
    for root, _, names in os.walk(path):
        for name in names:
            st = os.lstat(os.path.join(root, name))
            files[st.st_ino] = (st.st_blocks * 512, st.st_nlink)
            links[st.st_ino] += 1
    return str(sum(size for ino, (size, n) in files.items() if links[ino] >= n))


run.extra |= {
    "keys": keys,
    "click": click,
    "size": lambda to: size(*to),
    "repositories": make,
    "git": lambda args: git(*args),
    "put": lambda args: put(*args),
    "quiet": lambda args: quiet(Path(args[0]), args[1]),
    "drop": lambda path: Path(path).unlink(),
    "is there": lambda path: str(Path(path).exists()).lower(),
    "disk": disk,
}

if __name__ == "__main__":
    phases = sys.argv[1:] or ["trees"]
    if "trees4" in phases:
        run.more_env["PATH"] = str(HOME / ".local/bin")
    run.main(phases)
