#!/bin/bash
# The probe's launches, in order. Each `run` or `keep` line is one launch of the app in one build
# of it. A finding is recorded, not asserted, so this fails only when the harness itself broke.
# Usage: scripts/probe.sh <sections> <simulator id> <ios version> <device type>
#   <sections> is "all", or a list such as "stores kill": stores, phases, kill, shell, suffix,
#   controls, nolocalhost, restore, row1. "restore" needs "phases" before it in the same job.
#   "row1" is the first decision-table row alone, for a second iOS version.
#   The simulator is booted and trusts the job's CA (scripts/serve.sh).
set -uo pipefail
cd "$(dirname "$0")/.."

sections="$1"
udid="$2"
ios="${3:-}"
device="${4:-}"
bundle=dev.novadeck.probe.m2a
failed=0
wants() { [ "$sections" = "all" ] || [[ " $sections " == *" $1 "* ]]; }
# A fresh install, then the named tests.
run() { scripts/test.sh "$@" || failed=1; }
# The same, on the app and data already installed: a cold start.
keep() { M2A_KEEP_APP=1 scripts/test.sh "$@" || failed=1; }

# The real build: WKAppBoundDomains = localhost, novadeck.link. Stores and service workers.
if wants stores; then
  run main main "$udid" StoreTests LiveRelayTests
fi

# Only the first decision-table row: identifier stores with app-bound domains, and the cap.
if [ "$sections" = "row1" ]; then
  run row1 main "$udid" StoreTests
fi

if wants phases; then
  # A fresh install: storage, persist, ITP, and the first launch of the multi-launch cases.
  run phase1 main "$udid" StorageTests ITPTests/testSevenDayRuleOnAppBoundSlots \
    ITPTests/testWhatCountsAsInteraction Phase1Tests

  # A cold start on that data.
  keep phase2 main "$udid" Phase2Tests

  # What a backup would carry to another device: the app container's Library and Documents.
  # Kept aside now, because the next sections install the app afresh.
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1 || true
  sleep 3
  from="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
  rm -rf build/carried && mkdir -p build/carried
  for part in Library Documents; do
    if [ -d "$from/$part" ]; then ditto "$from/$part" "build/carried/$part"; fi
  done
  echo "kept $(find build/carried -type f | wc -l | tr -d ' ') files from the app's container"
fi

# A store made, written to, and the app killed a moment later; then what the next start finds.
# The first launch ends by killing its own process, so xcodebuild reports a failure there: that
# is the test, not a broken harness.
if wants kill; then
  rm -f out/state-kill.json
  scripts/test.sh kill main "$udid" KillTests/testWriteThenKill || true
  if [ -f out/state-kill.json ]; then
    keep kill-next-start main "$udid" KillTests/testTheStartAfterTheKill
  else
    echo "the kill launch left no state: it never got as far as the kill"
    failed=1
  fi
fi

# The channel's handler, and the Capacitor shell beside computer views.
if wants shell; then
  run shell main "$udid" ChannelTests CapacitorTests/testBridgeBesideComputerViews \
    CapacitorTests/testBridgeWithoutTheLimit ControlTests/testServiceWorkerInAnUnlimitedView
fi

# The other builds: the suffix check and the controls.
if wants suffix; then
  run suffix-only suffix-only "$udid" SuffixTests
  run suffix-full suffix-full "$udid" SuffixTests
fi
if wants controls; then
  run nokey nokey "$udid" ControlTests/testServiceWorkerWithoutTheKey CapacitorTests/testBridgeInThisVariant \
    ITPTests/testSevenDayRuleControl
fi
if wants nolocalhost; then
  run no-localhost no-localhost "$udid" CapacitorTests/testBridgeInThisVariant
fi

# A restore onto a second device: a new simulator, the same app, and the first one's container
# copied in. The new simulator's Keychain has never seen the install marker. Last, and with the
# first simulator shut down: two running simulators are more than a runner can carry.
if wants restore; then
  if [ ! -d build/carried/Library ]; then
    echo "restore: nothing was kept from the first simulator"
    exit 1
  fi
  echo "::group::restore: a second simulator with the first one's data"
  xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
  second="$(scripts/simulator.sh m2a-probe-restored "$ios" "$device")"
  xcrun simctl boot "$second"
  xcrun simctl bootstatus "$second" | tail -1
  xcrun simctl keychain "$second" add-root-cert build/certs/ca.pem
  scripts/settle.sh
  xcrun simctl install "$second" build/dd/Build/Products/Debug-iphonesimulator/M2AProbe.app
  to="$(xcrun simctl get_app_container "$second" "$bundle" data 2>/dev/null || true)"
  if [ -z "$to" ]; then
    # No data container until the app has run once.
    xcrun simctl launch "$second" "$bundle" >/dev/null 2>&1 || true
    sleep 5
    xcrun simctl terminate "$second" "$bundle" >/dev/null 2>&1 || true
    sleep 2
    to="$(xcrun simctl get_app_container "$second" "$bundle" data)"
  fi
  for part in Library Documents; do
    if [ -d "build/carried/$part" ]; then ditto "build/carried/$part" "$to/$part"; fi
  done
  ls "$to/Library/WebKit" 2>/dev/null || true
  echo "::endgroup::"
  keep restore main "$second" RestoreTests/testRestoreOntoASecondDevice
  keep restore-cold-start main "$second" RestoreTests/testColdStartAfterTheRestore
fi

exit $failed
