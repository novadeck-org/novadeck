#!/bin/bash
# Starts the built app in a simulator and checks that it came up: it is still running, it wrote
# its list of computers (so the plugin loaded, every policy of a computer's page was found, the
# install marker went into the Keychain and WebKit listed its stores), and the shell drew its
# first screen. Then it quits the app. It opens no computer: one is only ever on the relay.
#
# Usage: smoke.sh pick                         prints the id of a simulator to use
#        smoke.sh run <id> <App.app> <out>     the simulator is booted, or booting
set -euo pipefail

bundle="dev.novadeck.app"

pick() {
  xcrun simctl list devices available -j | python3 -c '
import json, re, sys

found = []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    # A plain iOS runtime. One made for a single new device has more to its name.
    version = re.search(r"SimRuntime\.iOS-(\d+)-(\d+)$", runtime)
    if not version:
        continue
    for device in devices:
        if device.get("isAvailable") and device["name"].startswith("iPhone"):
            found.append(((int(version[1]), int(version[2])), device["name"], device["udid"]))
if not found:
    sys.exit("no iPhone simulator on this machine")
newest = max(each[0] for each in found)
# The plainest name on the newest iOS: "iPhone 17" before "iPhone 17 Pro Max".
print(sorted((each for each in found if each[0] == newest), key=lambda each: (len(each[1]), each[1]))[0][2])
'
}

# Whether the screen shows more than one flat colour below the status bar: the launch screen
# and an empty web view are each one colour, and the shell's first screen has words on it.
drawn() {
  local shot="$1"
  sips -s format bmp "$shot" --out "$shot.bmp" > /dev/null 2>&1 || return 1
  python3 - "$shot.bmp" << 'EOF'
import struct, sys

data = open(sys.argv[1], "rb").read()
start, = struct.unpack_from("<I", data, 10)
width, height = struct.unpack_from("<ii", data, 18)
bits, = struct.unpack_from("<H", data, 28)
if bits not in (24, 32):
    sys.exit("a screenshot of %d bits a pixel can't be read here" % bits)
size = bits // 8
row = (bits * width + 31) // 32 * 4
rows = abs(height)
colours = set()
# Clear of the status bar's clock at the top and the home bar at the bottom, whichever way up
# the file keeps its rows.
for y in range(rows * 12 // 100, rows * 88 // 100, 4):
    at = start + y * row
    for x in range(0, width, 4):
        colours.add(data[at + x * size : at + x * size + 3])
print("the screen shows %d colours" % len(colours))
sys.exit(0 if len(colours) >= 8 else 1)
EOF
}

run() {
  local udid="$1" app="$2" out="$3"
  mkdir -p "$out"
  xcrun simctl bootstatus "$udid" -b | tail -1
  xcrun simctl install "$udid" "$app"

  local pid data list
  pid="$(xcrun simctl launch "$udid" "$bundle" | awk '{ print $NF }')"
  echo "The app started, as process $pid"
  data="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
  list="$data/Library/Application Support/computers/computers.json"

  local waited=0 up=no
  while [ "$waited" -lt 120 ]; do
    if ! kill -0 "$pid" 2> /dev/null; then
      echo "The app stopped by itself after about $waited seconds"
      break
    fi
    if [ -s "$list" ]; then
      xcrun simctl io "$udid" screenshot "$out/screen.png" > /dev/null 2>&1 || true
      if [ -s "$out/screen.png" ] && drawn "$out/screen.png"; then
        up=yes
        break
      fi
    fi
    sleep 3
    waited=$((waited + 3))
  done

  # A crash that comes a moment after the first screen is still a crash.
  if [ "$up" = yes ]; then
    sleep 5
    kill -0 "$pid" 2> /dev/null || up=no
  fi

  xcrun simctl io "$udid" screenshot "$out/screen.png" > /dev/null 2>&1 || true
  rm -f "$out/screen.png.bmp"
  cp "$HOME"/Library/Logs/DiagnosticReports/App-* "$out/" 2> /dev/null || true
  xcrun simctl terminate "$udid" "$bundle" > /dev/null 2>&1 || true
  xcrun simctl shutdown "$udid" > /dev/null 2>&1 || true

  if [ "$up" != yes ]; then
    if [ -s "$list" ]; then
      echo "The app wrote its list, and the shell's first screen never showed"
    else
      echo "The app never wrote its list of computers"
    fi
    return 1
  fi
  # The list as a first start leaves it: this phone's id, and nothing else yet.
  python3 - "$list" << 'EOF'
import json, sys

kept = json.load(open(sys.argv[1]))
assert kept.get("deviceId"), "the list names no device"
assert kept.get("pool") is None and not kept["unconfirmed"]
assert kept["deletions"] == [] and kept["stores"] == [], "the list isn't empty"
print("The app is up: it wrote its list, and the shell drew its first screen")
EOF
}

case "${1:-}" in
  pick) pick ;;
  run) run "$2" "$3" "$4" ;;
  *)
    echo "usage: smoke.sh pick | smoke.sh run <simulator id> <App.app> <out folder>" >&2
    exit 2
    ;;
esac
