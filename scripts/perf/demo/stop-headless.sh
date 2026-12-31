#!/bin/bash
# End an invisible GNOME Shell started by headless.sh together with all it
# started. Killing the dbus-run-session leader alone leaves the session's bus
# (dbus-daemon) and every service the bus started running: gvfsd-fuse and
# xdg-document-portal keep FUSE mounts at <dir>/runtime/gvfs and
# <dir>/runtime/doc, which the Files app lists as "gvfs" and "doc" (it shows
# mounts under the home folder), and goa, evolution, keyring daemons stay.
# Only processes whose XDG_RUNTIME_DIR is exactly <dir>/runtime are touched;
# the person's session (/run/user/<uid>) never matches.
#
#   scripts/perf/demo/stop-headless.sh <dir>          # list what would end
#   scripts/perf/demo/stop-headless.sh <dir> --kill   # unmount and end them
set -eu
D=$(realpath -m "$1")
RT="$D/runtime"
KILL=${2:-}
pids=()
for p in $(pgrep -u "$(id -u)"); do
  [ "$p" = "$$" ] && continue
  if { tr '\0' '\n' < "/proc/$p/environ"; } 2>/dev/null | grep -qxF "XDG_RUNTIME_DIR=$RT"; then
    pids+=("$p")
  fi
done
mounts=$(findmnt -rn -o TARGET | grep -F "$RT/" || true)
echo "runtime: $RT"
echo "processes: ${#pids[@]}"
for p in "${pids[@]}"; do echo "  $p $(ps -o comm= -p "$p" 2>/dev/null)"; done
echo "mounts: $(printf '%s' "$mounts" | grep -c . || true)"
[ -n "$mounts" ] && printf '  %s\n' $mounts
[ "$KILL" = "--kill" ] || exit 0

# The mounts first, while their daemons still answer; lazily if busy.
for m in $mounts; do
  fusermount3 -u "$m" 2>/dev/null || fusermount -u "$m" 2>/dev/null || fusermount3 -uz "$m" || true
done
[ ${#pids[@]} -gt 0 ] && kill -TERM "${pids[@]}" 2>/dev/null || true
for _ in $(seq 1 20); do
  left=()
  for p in "${pids[@]}"; do [ -d "/proc/$p" ] && left+=("$p"); done
  [ ${#left[@]} -eq 0 ] && break
  sleep 0.25
done
echo "left after TERM: ${#left[@]} ${left[*]:-}"
echo "mounts left: $(findmnt -rn -o TARGET | grep -cF "$RT/" || true)"
