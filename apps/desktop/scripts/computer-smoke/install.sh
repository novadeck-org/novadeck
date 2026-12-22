#!/usr/bin/env bash
# Installs a desktop for the smoke test on CI: bash install.sh GNOME|KDE|wlroots|x11
set -euo pipefail

portal=(pipewire wireplumber xdg-desktop-portal python3-gi gir1.2-atspi-2.0 at-spi2-core)
case "$1" in
  GNOME) packages=("${portal[@]}" gnome-shell xdg-desktop-portal-gnome) ;;
  KDE) packages=("${portal[@]}" kwin-wayland xdg-desktop-portal-kde plasma-workspace qt6-wayland qml6-module-org-kde-kirigami) ;;
  wlroots) packages=(sway) ;;
  x11) packages=(xvfb xauth libxtst6) ;;
  *)
    echo "Unknown desktop: $1" >&2
    exit 1
    ;;
esac
# A third-party feed on the image can fail even when Ubuntu is reachable.
ubuntu=/etc/apt/sources.list.d/ubuntu.sources
[[ -f $ubuntu ]] || ubuntu=/etc/apt/sources.list
sources=(-o "Dir::Etc::sourcelist=$ubuntu" -o Dir::Etc::sourceparts=-)
packages+=(dbus-daemon libgl1-mesa-dri libgtk-3-0t64 libasound2t64)
install=(apt-get "${sources[@]}" install -y --no-install-recommends)
sudo apt-get "${sources[@]}" update -qq
# The mirror can stall for minutes partway (Quality run 49837382927). A new try
# connects again and keeps what has arrived. The install fetches what is left.
for _ in 1 2; do
  sudo timeout --kill-after=10s 100 "${install[@]}" --download-only "${packages[@]}" && break
done
sudo env DEBIAN_FRONTEND=noninteractive "${install[@]}" "${packages[@]}"
