#!/bin/bash
# Called only by computer-smoke.mjs inside its new session bus and empty runtime directory.
set -euo pipefail
if [[ $HOME != */novadeck-computer-* || ${XDG_RUNTIME_DIR:-} != "$HOME/run" ||
      -n ${DISPLAY:-} || -n ${WAYLAND_DISPLAY:-} || -z ${DBUS_SESSION_BUS_ADDRESS:-} ]]; then
  echo 'Run computer-smoke.mjs to start a private desktop.' >&2
  exit 1
fi
desktop=$1
out=$2
electron=$3
shift 3

if [[ $desktop == x11 ]]; then
  # The wider screen exercises the conversion back from screenshot coordinates.
  exec xvfb-run -a -s '-screen 0 1920x1080x24' "$electron" --no-sandbox --ozone-platform=x11 "$@"
fi

export XDG_CURRENT_DESKTOP="$desktop" XDG_SESSION_TYPE=wayland LIBGL_ALWAYS_SOFTWARE=1
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true; wait' EXIT
# GNOME's input method can activate the portal while the compositor starts. Give D-Bus
# the right backend and socket first, or it can start a portal without RemoteDesktop.
if [[ $desktop != wlroots ]]; then
  dbus-update-activation-environment WAYLAND_DISPLAY=smoke-0 XDG_CURRENT_DESKTOP XDG_SESSION_TYPE
  if [[ $desktop == KDE ]]; then
    export QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 QT_QUICK_BACKEND=software QT_QPA_PLATFORM=wayland
    # KWin reads the portal's Wayland interfaces through Plasma's application menu.
    export XDG_MENU_PREFIX=plasma-
    dbus-update-activation-environment QT_LINUX_ACCESSIBILITY_ALWAYS_ON QT_QUICK_BACKEND QT_QPA_PLATFORM XDG_MENU_PREFIX
  fi
  pipewire >"$out/pipewire.log" 2>&1 &
  pids+=("$!")
  sleep 0.5
  wireplumber >"$out/wireplumber.log" 2>&1 &
  pids+=("$!")
fi
case $desktop in
  GNOME)
    gnome-shell --headless --no-x11 --virtual-monitor 1280x800 --wayland-display smoke-0 >"$out/gnome.log" 2>&1 &
    ;;
  KDE)
    kwin_wayland --virtual --width 1280 --height 800 --socket smoke-0 --no-lockscreen --no-kactivities --no-global-shortcuts >"$out/kwin.log" 2>&1 &
    ;;
  wlroots)
    printf 'output * resolution 1280x800\nxwayland disable\n' >"$HOME/config"
    WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 sway -c "$HOME/config" >"$out/sway.log" 2>&1 &
    ;;
  *) exit 1 ;;
esac
pids+=("$!")
# Sway picks its socket name. Only this compositor has access to the empty runtime directory.
case $desktop in
  GNOME) gdbus wait --session --timeout=30 org.gnome.Mutter.RemoteDesktop ;;
  KDE) gdbus wait --session --timeout=30 org.kde.KWin ;;
  wlroots) sleep 3 ;;
esac
sockets=("$XDG_RUNTIME_DIR"/wayland-* "$XDG_RUNTIME_DIR"/smoke-0)
for socket in "${sockets[@]}"; do
  if [[ -S $socket ]]; then export WAYLAND_DISPLAY=${socket##*/}; break; fi
done
: "${WAYLAND_DISPLAY:?No private compositor started}"
launch=()
if [[ $desktop != wlroots ]]; then
  export SMOKE_PORTAL
  SMOKE_PORTAL="$(dirname "$0")/share.py"
  portal=org.freedesktop.portal.Desktop
  gdbus wait --session --timeout=40 --activate "$portal"
  if [[ $desktop == GNOME ]]; then
    sleep 3
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
      --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>'
    launch=(python3 "$SMOKE_PORTAL")
  elif [[ $desktop == KDE ]]; then
    # KWin can activate the portal before its Wayland socket exists. Even
    # a portal offering RemoteDesktop may have lost other interfaces while
    # its backend was starting. With the socket ready, start a fresh owner.
    python3 - "$portal" <<'PY'
import os
import select
import signal
import sys
from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION)

def owner():
    return bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                         "GetConnectionUnixProcessID", GLib.Variant("(s)", (sys.argv[1],)),
                         None, 0, 5000, None).unpack()[0]

# Pin the process and confirm the private bus still identifies it before signalling.
pid = owner()
fd = os.pidfd_open(pid)
if owner() != pid:
    raise RuntimeError("The private desktop portal changed owners")
signal.pidfd_send_signal(fd, signal.SIGTERM)
if not select.select([fd], [], [], 10)[0]:
    raise RuntimeError("The private desktop portal did not exit")
PY
    gdbus wait --session --timeout=40 --activate "$portal"
    for interface in Settings FileChooser RemoteDesktop; do
      echo "Checking the KDE portal's $interface interface."
      gdbus call --session --timeout=10 --dest "$portal" --object-path /org/freedesktop/portal/desktop \
        --method org.freedesktop.DBus.Properties.Get "org.freedesktop.portal.$interface" version
    done
  fi
fi
"${launch[@]}" "$electron" --no-sandbox --ozone-platform=wayland "$@"
