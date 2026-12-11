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
TEST_RUNNER_M2A_OUT="$PWD/out" TEST_RUNNER_M2A_PORT="${M2A_PORT:-8443}" TEST_RUNNER_M2A_LABEL="$label" \
  xcodebuild test \
  -project M2AProbe.xcodeproj -scheme M2AProbe \
  -destination "platform=iOS Simulator,id=$udid" \
  -derivedDataPath build/dd \
  -resultBundlePath "out/xcresult/$label.xcresult" \
  -parallel-testing-enabled NO \
  "${only[@]}" \
  "M2A_VARIANT=$variant" \
  > "out/logs/$label.log" 2>&1
status=$?
grep -E "M2A-RESULT|Test Case .*(passed|failed)|error:|Executed [0-9]+ tests|\*\* TEST|\*\* BUILD|Testing failed|crash" "out/logs/$label.log" | cut -c1-600
echo "::endgroup::"
echo "$label: xcodebuild exited $status"
exit $status
