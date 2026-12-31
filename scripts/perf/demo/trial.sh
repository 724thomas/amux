#!/bin/bash
# A trial amux (bun run tauri dev, with a driver injected by
# scripts/perf/vite.e2e.config.ts) on the invisible GNOME Shell of
# scripts/perf/demo/headless.sh, so its windows never show on the real screen.
# Its own socket, session file, schedules, chat logs and usage file (under
# <run-dir>); the person's amux and its socket are not touched. Run it with setsid and
# end it with `kill -- -<pid>` (this script's pid leads the group).
#
#   scripts/perf/demo/trial.sh <headless-dir> <run-dir> <driver> [w h (logical px)]
set -eu
cd "$(dirname "$0")/../../.."
HL=$(realpath "$1")
D=$(realpath -m "$2")
DRIVER=$3
W=${4:-1000}
H=${5:-900}
mkdir -p "$D"
# This shell may run inside the person's amux and Claude: none of their
# AMUX_* / CLAUDE* variables may reach the trial (it would talk to their amux).
unsets=$(env | grep -o -E '^(AMUX_|CLAUDE)[A-Za-z0-9_]*' | sed 's/^/-u /' | tr '\n' ' ')
# shellcheck disable=SC2086
exec env $unsets -u DISPLAY \
  PATH="$HOME/.bun/bin:$PATH" WAYLAND_DISPLAY="$HL/runtime/demo-wl" GDK_BACKEND=wayland \
  DBUS_SESSION_BUS_ADDRESS="$(cat "$HL/bus")" WEBKIT_FORCE_VBLANK_TIMER=1 \
  AMUX_SOCKET="/run/user/$(id -u)/amux-dev.sock" AMUX_SESSION_FILE="$D/session.json" \
  AMUX_SCHEDULES_FILE="$D/schedules.json" \
  AMUX_CHAT_LOG_DIR="$D" AMUX_USAGE_FILE="$D/usage.json" VITE_AMUX_E2E="$DRIVER" \
  bun run tauri dev --config "{\"build\":{\"beforeDevCommand\":\"bunx --bun vite --config scripts/perf/vite.e2e.config.ts --port 5273 --strictPort\",\"devUrl\":\"http://localhost:5273\"},\"app\":{\"windows\":[{\"title\":\"amux\",\"width\":$W,\"height\":$H,\"resizable\":true,\"fullscreen\":false}]}}"
