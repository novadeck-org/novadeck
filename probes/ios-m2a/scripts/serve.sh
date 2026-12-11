#!/bin/bash
# Points the probe's host names at this machine, makes the job's CA and certificate, trusts the
# CA in the given simulators, and starts the test server. For a CI runner: it edits /etc/hosts.
# Usage: scripts/serve.sh <simulator id>...
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${M2A_PORT:-8443}"
hosts="m2a-a.novadeck.link m2a-b.novadeck.link"
for n in 1 2 3 4 5 6; do hosts="$hosts m2a-$n.novadeck.link"; done
hosts="$hosts relay.m2a-probe.workers.dev other.m2a-probe.workers.dev relay.m2a-other.workers.dev"

echo "127.0.0.1 $hosts" | sudo tee -a /etc/hosts >/dev/null
sudo dscacheutil -flushcache || true

scripts/make-certs.sh
for udid in "$@"; do
  xcrun simctl keychain "$udid" add-root-cert build/certs/ca.pem
done

mkdir -p out
nohup node server/server.mjs --port "$PORT" --cert build/certs/cert.pem --key build/certs/key.pem \
  --log out/requests.jsonl > out/server.log 2>&1 &
echo $! > build/server.pid

# From the Mac itself: the name resolves, the certificate checks against the job's CA.
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS --cacert build/certs/ca.pem "https://m2a-a.novadeck.link:${PORT}/__server/ping"; then
    echo
    exit 0
  fi
  sleep 1
done
echo "the probe's server never answered" >&2
cat out/server.log >&2
exit 1
