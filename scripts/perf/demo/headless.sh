#!/bin/bash
# An invisible GNOME Shell for recording the README demo clips: headless, one
# virtual monitor, nothing on the real screen. Its D-Bus bus, runtime dir,
# home and settings are its own (under <dir>), so the person's desktop, dconf
# and files are never read or written by it. Only PipeWire is shared: the
# shell's screen cast goes out through the person's PipeWire, as any
# recording does.
#
#   scripts/perf/demo/headless.sh <dir> [WxH physical pixels, default 3200x1800] [scale, default 2]
#
# Scale 2: 3200x1800 is a 1600x900 desktop drawn at twice the pixels. Scale 1
# (clip D): every pixel a CSS pixel, for a files window too big for 1600x900.
# --unsafe-mode lets org.gnome.Shell.Eval place the windows (only on this
# private bus). Writes <dir>/bus (the bus address) and the Wayland socket
# <dir>/runtime/demo-wl, then runs until gnome-shell ends. End it with
# `stop-headless.sh <dir> --kill`: killing the dbus-run-session leader alone
# leaves the bus and its services running, and their FUSE mounts
# (<dir>/runtime/doc, gvfs) show up in the Files app.
# WxH may carry a refresh rate (2560x1472@120): at 60 Hz a recording gets
# about 52 pictures a second, at 120 Hz every 1/60 s has a new one.
set -eu
D=$(realpath -m "$1")
SIZE=${2:-3200x1800}
SCALE=${3:-2}
mkdir -p "$D/runtime" "$D/home" "$D/config/glib-2.0/settings" "$D/data" "$D/cache" "$D/state"
chmod 700 "$D/runtime"
rm -f "$D/bus" "$D/runtime/demo-wl" "$D/runtime/demo-wl.lock"
cat > "$D/config/glib-2.0/settings/keyfile" <<EOF
[org/gnome/desktop/interface]
scaling-factor=uint32 $SCALE
color-scheme='prefer-dark'
gtk-theme='Yaru-dark'
enable-animations=false

[org/gnome/desktop/notifications]
show-banners=false

[org/gnome/desktop/session]
idle-delay=uint32 0

[org/gnome/desktop/screensaver]
lock-enabled=false
idle-activation-enabled=false

[org/gnome/shell]
welcome-dialog-last-shown-version='999'
EOF
exec env -i \
  HOME="$D/home" USER="$USER" LOGNAME="$USER" PATH=/usr/local/bin:/usr/bin:/bin \
  LANG=ko_KR.UTF-8 XDG_SESSION_TYPE=wayland \
  XDG_RUNTIME_DIR="$D/runtime" PIPEWIRE_RUNTIME_DIR="/run/user/$(id -u)" \
  XDG_CONFIG_HOME="$D/config" XDG_DATA_HOME="$D/data" XDG_CACHE_HOME="$D/cache" XDG_STATE_HOME="$D/state" \
  GSETTINGS_BACKEND=keyfile \
  dbus-run-session -- sh -c 'echo "$DBUS_SESSION_BUS_ADDRESS" > "$0/bus"; exec gnome-shell --headless --no-x11 --unsafe-mode --virtual-monitor "$1" --wayland-display demo-wl' "$D" "$SIZE"
