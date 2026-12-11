#!/bin/bash
# The probe's launches, in order. Each `run` or `keep` line is one launch of the app in one build
# of it. A finding is recorded, not asserted, so this fails only when the harness itself broke.
# Usage: scripts/probe.sh <sections> <simulator id> [second simulator id]
#   <sections> is "all", or a list such as "stores kill": stores, phases, kill, shell, suffix,
#   controls. "phases" needs the second simulator.
#   The simulators are booted and trust the job's CA (scripts/serve.sh).
set -uo pipefail
cd "$(dirname "$0")/.."

sections="$1"
udid="$2"
second="${3:-}"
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

if wants phases; then
  # A fresh install: storage, persist, ITP, and the first launch of the multi-launch cases.
  run phase1 main "$udid" StorageTests ITPTests/testSevenDayRuleOnAppBoundSlots Phase1Tests

  # A cold start on that data.
  keep phase2 main "$udid" Phase2Tests

  # A restore onto a second device: the second simulator, the same app, and the first one's
  # container copied in (its Library and Documents, as a backup would carry them). The second
  # simulator's Keychain has never seen the install marker.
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
  run no-localhost no-localhost "$udid" CapacitorTests/testBridgeInThisVariant
fi

exit $failed
