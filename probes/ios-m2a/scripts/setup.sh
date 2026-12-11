#!/bin/bash
# Fetches the two pinned tools the build needs, checks each against its hash, and makes the Xcode
# project. Nothing here is installed on the machine: it all lands in build/ and vendor/.
set -euo pipefail
cd "$(dirname "$0")/.."

XCODEGEN_VERSION=2.49.1
XCODEGEN_SHA256=85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b
CAPACITOR_VERSION=9.1.1
CAPACITOR_SHA512="fg4ylRnk52MsxcHdwZrXqw8+TT1oULDXX+eowHIwu68aUahBuz+Wgj1WzM/T+SHc0k6gEsKMNBNLnyeZQ+F2xg=="

mkdir -p build/tools vendor

# XcodeGen: the project file is generated, so the branch holds a readable spec instead.
curl -fsSL -o build/tools/xcodegen.zip \
  "https://github.com/yonaskolb/XcodeGen/releases/download/${XCODEGEN_VERSION}/xcodegen.zip"
echo "${XCODEGEN_SHA256}  build/tools/xcodegen.zip" | shasum -a 256 -c -
rm -rf build/tools/xcodegen
unzip -q build/tools/xcodegen.zip -d build/tools

# Capacitor 9's iOS code ships in its npm package as a local Swift package.
curl -fsSL -o build/tools/capacitor-ios.tgz \
  "https://registry.npmjs.org/@capacitor/ios/-/ios-${CAPACITOR_VERSION}.tgz"
actual="$(openssl dgst -sha512 -binary build/tools/capacitor-ios.tgz | base64 | tr -d '\n')"
if [ "$actual" != "$CAPACITOR_SHA512" ]; then
  echo "@capacitor/ios ${CAPACITOR_VERSION}: the tarball's hash doesn't match the pinned one" >&2
  exit 1
fi
rm -rf vendor/capacitor-ios
mkdir -p vendor/capacitor-ios
tar -xzf build/tools/capacitor-ios.tgz -C vendor/capacitor-ios --strip-components 1

node scripts/make-plists.mjs
build/tools/xcodegen/bin/xcodegen generate --spec project.yml
