#!/bin/bash
# Makes the probe's own simulator device on the pinned iOS runtime and prints its id. The device
# is new, so nothing on it is left over from another job.
# Usage: scripts/simulator.sh <name> <ios version, such as 27.2> [device type]
set -euo pipefail

name="$1"
version="$2"
type="${3:-iPhone 17}"

runtime="$(xcrun simctl list runtimes -j | python3 -c '
import json, sys
want, device = sys.argv[1], sys.argv[2]
runtimes = [r for r in json.load(sys.stdin)["runtimes"] if r.get("isAvailable") and ".iOS-" in r["identifier"]]
match = [r for r in runtimes if r["version"] == want or r["version"].startswith(want + ".")]
if not match:
    sys.exit("no iOS %s runtime; have: %s" % (want, ", ".join(r["version"] for r in runtimes)))
# One iOS version can have several runtimes, some for a single new device (such as
# iOS-27-2-iPhone19-4). Take one that lists the device type; of those, the plainest name.
fits = [r for r in match if any(d.get("name") == device for d in r.get("supportedDeviceTypes", []))]
print(sorted(fits or match, key=lambda r: (len(r["identifier"]), r["identifier"]))[0]["identifier"])
' "$version" "$type")"
echo "runtime: $runtime" >&2

if ! xcrun simctl create "$name" "$type" "$runtime"; then
  echo "simctl create failed for $type on $runtime" >&2
  xcrun simctl list runtimes >&2
  exit 1
fi
