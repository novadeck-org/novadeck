#!/bin/bash
# Called only by computer-smoke.mjs inside its new session bus and empty runtime directory.
set -euo pipefail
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
case $desktop in
  GNOME)
    gnome-shell --headless --no-x11 --virtual-monitor 1280x800 --wayland-display smoke-0 >"$out/gnome.log" 2>&1 &
    ;;
  KDE)
    export QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 QT_QUICK_BACKEND=software QT_QPA_PLATFORM=wayland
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
sleep 3
sockets=("$XDG_RUNTIME_DIR"/wayland-* "$XDG_RUNTIME_DIR"/smoke-0)
for socket in "${sockets[@]}"; do
  if [[ -S $socket ]]; then export WAYLAND_DISPLAY=${socket##*/}; break; fi
done
: "${WAYLAND_DISPLAY:?No private compositor started}"
if [[ $desktop != wlroots ]]; then
  pipewire >"$out/pipewire.log" 2>&1 &
  pids+=("$!")
  wireplumber >"$out/wireplumber.log" 2>&1 &
  pids+=("$!")
  dbus-update-activation-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE
  # Start the backend before opening the helper. KWin's output list starts empty.
  gdbus introspect --session --dest org.freedesktop.portal.Desktop --object-path /org/freedesktop/portal/desktop >/dev/null
  sleep 3
  if [[ $desktop == GNOME ]]; then
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
      --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>'
  fi
  export SMOKE_PORTAL
  SMOKE_PORTAL="$(dirname "$0")/share.py"
fi
"$electron" --no-sandbox --ozone-platform=wayland "$@"
