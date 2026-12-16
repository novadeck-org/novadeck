#!/usr/bin/env bash
# Runs the Android project's Gradle with the arguments given, and runs it again after a wait when
# a download failed, so Maven Central's "429 Too Many Requests" or a server's bad minutes don't
# fail a release. What a run already downloaded stays in ~/.gradle for the next.
#
#   gradle-retry.sh <gradle arguments...>
#
# A download failed when a request did, timed out, or was refused with a 429 or 5xx, Gradle's own
# or the wrapper's. Any other failure ends at once, a dependency that doesn't exist ("Could not
# find") and one whose checksum is wrong included. GRADLE_RETRY_PAUSES is the seconds to wait
# before each run after the first: some 18 minutes in all.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../android"
downloads="Could not (GET|HEAD|download|get resource) |Received status code (429|5[0-9][0-9])|HTTP response code: (429|5[0-9][0-9])|java\.net\.(SocketTimeout|Connect|UnknownHost)Exception"
read -r -a pauses <<< "${GRADLE_RETRY_PAUSES:-60 120 300 600}"
attempts=$((${#pauses[@]} + 1))
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

for ((attempt = 1; attempt <= attempts; attempt++)); do
  if ./gradlew "$@" 2>&1 | tee "$log"; then
    exit 0
  fi
  if ((attempt == attempts)) || ! grep -q -E "$downloads" "$log"; then
    exit 1
  fi
  pause="${pauses[attempt - 1]}"
  echo "::warning::A download failed during the Android build (attempt $attempt of $attempts); again in $pause s."
  sleep "$pause"
done
