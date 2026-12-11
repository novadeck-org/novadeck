#!/bin/bash
# The probe's launches, in order. Each line of `run` is one launch of the app in one build of it.
# A finding is recorded, not asserted, so this fails only when the harness itself broke.
# Usage: scripts/probe.sh full <simulator id> <second simulator id>
#        scripts/probe.sh row1 <simulator id>
#   The simulators are booted and trust the job's CA (scripts/serve.sh).
#   row1 runs only the first decision-table row: identifier stores with app-bound domains.
set -uo pipefail
cd "$(dirname "$0")/.."

mode="$1"
udid="$2"
second="${3:-}"
bundle=dev.novadeck.probe.m2a
failed=0
run() { scripts/test.sh "$@" || failed=1; }
# The same, on the app and data already installed: a cold start.
keep() { M2A_KEEP_APP=1 scripts/test.sh "$@" || failed=1; }

# 1. The real build: WKAppBoundDomains = localhost, novadeck.link. Stores and service workers.
run main main "$udid" StoreTests LiveRelayTests
if [ "$mode" = "row1" ]; then exit $failed; fi

# 2. A fresh install: storage, persist, ITP, and the first launch of the multi-launch cases.
run phase1 main "$udid" StorageTests ITPTests/testSevenDayRuleOnAppBoundSlots Phase1Tests

# 3. A cold start on that data.
keep phase2 main "$udid" Phase2Tests

# 4. A restore onto a second device: the second simulator, the same app, and the first one's
#    container copied in (its Library and Documents, as a backup would carry them). The second
#    simulator's Keychain has never seen the install marker.
echo "::group::restore: a second simulator with the first one's data"
app="build/dd/Build/Products/Debug-iphonesimulator/M2AProbe.app"
xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1 || true
sleep 3
xcrun simctl install "$second" "$app"
from="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
to="$(xcrun simctl get_app_container "$second" "$bundle" data)"
for part in Library Documents; do
  if [ -d "$from/$part" ]; then ditto "$from/$part" "$to/$part"; fi
done
echo "copied $(find "$from/Library" -type f | wc -l | tr -d ' ') files from the first simulator's container"
ls "$to/Library/WebKit" 2>/dev/null || true
echo "::endgroup::"
keep restore main "$second" RestoreTests/testRestoreOntoASecondDevice
keep restore-cold-start main "$second" RestoreTests/testColdStartAfterTheRestore

# 5. The channel's handler, and the Capacitor shell beside computer views.
run shell main "$udid" ChannelTests CapacitorTests/testBridgeBesideComputerViews \
  CapacitorTests/testBridgeWithoutTheLimit ControlTests/testServiceWorkerInAnUnlimitedView

# 6. The other builds: the suffix check and the controls.
run suffix-only suffix-only "$udid" SuffixTests
run suffix-full suffix-full "$udid" SuffixTests
run nokey nokey "$udid" ControlTests/testServiceWorkerWithoutTheKey CapacitorTests/testBridgeInThisVariant \
  ITPTests/testSevenDayRuleControl
run no-localhost no-localhost "$udid" CapacitorTests/testBridgeInThisVariant

exit $failed
