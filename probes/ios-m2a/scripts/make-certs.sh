#!/bin/bash
# Makes a throwaway CA and one server certificate for the probe's host names, in build/certs/.
# The CA exists only in the job: its key never leaves the runner, isn't uploaded, and is trusted
# only by the job's simulator (`simctl keychain add-root-cert`). Both expire in two days.
set -euo pipefail

dir="$(cd "$(dirname "$0")/.." && pwd)/build/certs"
mkdir -p "$dir"
cd "$dir"

cat > ca.cnf <<'CNF'
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no
[dn]
CN = Novadeck M2a probe CA (throwaway, this job only)
[v3_ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
CNF

cat > server.cnf <<'CNF'
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:*.novadeck.link, DNS:*.m2a-probe.workers.dev, DNS:*.m2a-other.workers.dev, DNS:localhost, IP:127.0.0.1
CNF

openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 -config ca.cnf -keyout ca-key.pem -out ca.pem 2>/dev/null
openssl req -newkey rsa:2048 -nodes -sha256 -subj "/CN=Novadeck M2a probe server" -keyout key.pem -out server.csr 2>/dev/null
openssl x509 -req -sha256 -days 2 -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -extfile server.cnf -out cert.pem 2>/dev/null
openssl verify -CAfile ca.pem cert.pem
