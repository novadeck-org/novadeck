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
want = sys.argv[1]
runtimes = [r for r in json.load(sys.stdin)["runtimes"] if r.get("isAvailable") and ".iOS-" in r["identifier"]]
match = [r for r in runtimes if r["version"] == want or r["version"].startswith(want + ".")]
if not match:
    sys.exit("no iOS %s runtime; have: %s" % (want, ", ".join(r["version"] for r in runtimes)))
print(sorted(match, key=lambda r: r["version"])[-1]["identifier"])
' "$version")"

# On a runner that has only just started, CoreSimulator can answer "Incompatible device" for a
# pair it accepts a few seconds later (probe run 48786086247), so try a few times.
for attempt in 1 2 3 4 5; do
  if xcrun simctl create "$name" "$type" "$runtime"; then exit 0; fi
  echo "simctl create failed (attempt $attempt) for $type on $runtime" >&2
  sleep 10
done
xcrun simctl list devicetypes >&2
exit 1
