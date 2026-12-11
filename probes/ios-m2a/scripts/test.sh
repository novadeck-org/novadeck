#!/bin/bash
# One run of the tests in one variant of the app: builds what changed (the variant's Info.plist),
# installs, and runs the named tests inside the app.
# Usage: scripts/test.sh <label> <variant> <simulator id> <test>...
#   <test> is a class or class/method in M2AProbeTests, such as StoreTests or SuffixTests/testX.
#   M2A_KEEP_APP=1 leaves the installed app and its data in place (for a cold start on old data).
set -uo pipefail
cd "$(dirname "$0")/.."

label="$1"
variant="$2"
udid="$3"
shift 3

mkdir -p out/logs out/xcresult
only=()
for test in "$@"; do only+=("-only-testing:M2AProbeTests/$test"); done

if [ "${M2A_KEEP_APP:-0}" != "1" ]; then
  xcrun simctl uninstall "$udid" dev.novadeck.probe.m2a >/dev/null 2>&1 || true
fi

echo "::group::$label ($variant)"
rm -rf "out/xcresult/$label.xcresult"

# If the log stops growing while the app is running, say what the app is doing: a stack sample
# and what is on the simulator's screen. Twice at most.
(
  taken=0
  while [ "$taken" -lt 2 ]; do
    sleep 15
    [ -f "out/logs/$label.log" ] || continue
    age=$(( $(date +%s) - $(stat -f %m "out/logs/$label.log") ))
    [ "$age" -ge 60 ] || continue
    pid="$(pgrep -n -x M2AProbe || true)"
    [ -n "$pid" ] || continue
    taken=$((taken + 1))
    echo "stalled for ${age}s at $(date -u +%H:%M:%S), load $(sysctl -n vm.loadavg)" >> "out/logs/$label.stall-$taken.txt"
    sample "$pid" 3 -mayDie >> "out/logs/$label.stall-$taken.txt" 2>&1 || true
    xcrun simctl io "$udid" screenshot "out/logs/$label.stall-$taken.png" >/dev/null 2>&1 || true
    sleep 60
  done
) >/dev/null 2>&1 &
watchdog=$!
TEST_RUNNER_M2A_OUT="$PWD/out" TEST_RUNNER_M2A_PORT="${M2A_PORT:-8443}" TEST_RUNNER_M2A_LABEL="$label" \
  xcodebuild test \
  -project M2AProbe.xcodeproj -scheme M2AProbe \
  -destination "platform=iOS Simulator,id=$udid" \
  -derivedDataPath build/dd \
  -resultBundlePath "out/xcresult/$label.xcresult" \
  -parallel-testing-enabled NO \
  -test-timeouts-enabled YES -default-test-execution-time-allowance 180 \
  -maximum-test-execution-time-allowance 300 \
  "${only[@]}" \
  "M2A_VARIANT=$variant" \
  > "out/logs/$label.log" 2>&1
status=$?
kill "$watchdog" 2>/dev/null || true
wait "$watchdog" 2>/dev/null || true
grep -E "M2A-RESULT|M2A-APP|Test Case .*(passed|failed)|error:|Executed [0-9]+ tests|\*\* TEST|\*\* BUILD|Testing failed|crash" "out/logs/$label.log" | cut -c1-600
echo "::endgroup::"
for stall in "out/logs/$label".stall-*.txt; do
  [ -f "$stall" ] || continue
  echo "--- $stall"
  head -1 "$stall"
  grep -m1 -A28 "Thread_.*com.apple.main-thread\|Call graph:" "$stall" | cut -c1-200
done
echo "$label: xcodebuild exited $status, load $(sysctl -n vm.loadavg)"
exit $status
