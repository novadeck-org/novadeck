#!/usr/bin/env bash
# Checks a release APK as built, before it goes to anyone (the workspace's
# architecture/mobile-rfc.md, "A release requirement"): signed with a key that isn't Android's
# debug key (and, when one is given, with the release's own certificate), of the app and version
# the release names, not debuggable, and with web view debugging off.
#
# Web view debugging is one switch for the whole process. Capacitor's Bridge sets it from
# `android.webContentsDebuggingEnabled` in the app's assets/capacitor.config.json, and with no
# such key, from whether the app is debuggable (CapConfig.java). So it is off when the shipped
# config leaves it out or says false, the manifest isn't debuggable, and Bridge's is the one
# call in the app's code that sets it.
#
#   check-release-apk.sh <apk> <version name> <version code> [<certificate SHA-256>]
#
# The certificate's SHA-256 is hex, with or without colons, in either case: a release passes
# ANDROID_RELEASE_CERT_SHA256, so an APK signed with any other key fails, a replaced one included.
#
# Needs the Android SDK's build-tools (ANDROID_HOME, the newest there) and node.
set -euo pipefail

if [[ $# -ne 3 && $# -ne 4 ]]; then
  echo "usage: $0 <apk> <version name> <version code> [<certificate SHA-256>]" >&2
  exit 2
fi
apk="$1"
name="$2"
code="$3"
pinned="$(printf '%s' "${4:-}" | tr -d ':' | tr '[:upper:]' '[:lower:]')"
if [[ $# -eq 4 && ! "$pinned" =~ ^[0-9a-f]{64}$ ]]; then
  echo "::error::The certificate SHA-256 given isn't 64 hex digits." >&2
  exit 1
fi

fail() {
  echo "::error::$1" >&2
  exit 1
}

[[ -f "$apk" ]] || fail "No APK at $apk."
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[[ -n "$sdk" && -d "$sdk/build-tools" ]] || fail "No Android SDK: set ANDROID_HOME."
tools="$sdk/build-tools/$(find "$sdk/build-tools" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort -V | tail -n 1)"
echo "Checking with $tools."
for tool in apksigner aapt2 dexdump; do
  [[ -x "$tools/$tool" ]] || fail "No $tool in $tools."
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Signed, by every scheme the app's oldest Android checks (v2 and later from Android 7), and not
# with the debug key Android's tools make on any computer.
if ! "$tools/apksigner" verify --verbose --print-certs "$apk" > "$work/signer.txt"; then
  cat "$work/signer.txt" >&2
  fail "apksigner doesn't verify the APK."
fi
grep -q '^Verified using v2 scheme (APK Signature Scheme v2): true$' "$work/signer.txt" ||
  fail "The APK isn't signed with APK Signature Scheme v2."
# apksigner names a signer as its version has it ("Signer #1 certificate …" in 36, "V2 Signer:
# certificate …" in 37), and may list one key once per scheme, so the keys are counted by their
# certificates' digests.
signers="$(awk '/Signer.*certificate SHA-256 digest: / { print $NF }' "$work/signer.txt" | sort -u | wc -l)"
if [[ "$signers" != 1 ]]; then
  grep 'Signer\|^Verified' "$work/signer.txt" >&2 || cat "$work/signer.txt" >&2
  fail "The APK is signed with $signers keys, not one."
fi
grep -q 'Signer.*certificate DN: .*CN=Android Debug' "$work/signer.txt" &&
  fail "The APK is signed with Android's debug key."
grep -m 2 'Signer.*certificate \(DN\|SHA-256 digest\):' "$work/signer.txt"
if [[ -n "$pinned" ]]; then
  signer="$(awk '/Signer.*certificate SHA-256 digest: / { print $NF; exit }' "$work/signer.txt")"
  [[ "$signer" == "$pinned" ]] ||
    fail "The APK is signed with certificate $signer, not the release's $pinned (ANDROID_RELEASE_CERT_SHA256)."
fi

# The app and version the release names, and not debuggable.
"$tools/aapt2" dump badging "$apk" > "$work/badging.txt"
expected="package: name='dev.novadeck.app' versionCode='$code' versionName='$name'"
head -n 1 "$work/badging.txt" | grep -qF "$expected" ||
  fail "The APK is $(head -n 1 "$work/badging.txt"), not $expected."
grep -q '^application-debuggable' "$work/badging.txt" && fail "The APK is debuggable."
"$tools/aapt2" dump xmltree --file AndroidManifest.xml "$apk" > "$work/manifest.txt"
grep -q 'android:debuggable' "$work/manifest.txt" && fail "The APK's manifest names android:debuggable."

# The config Capacitor reads at start, as shipped.
unzip -p "$apk" assets/capacitor.config.json > "$work/capacitor.config.json" ||
  fail "The APK has no assets/capacitor.config.json."
node -e '
  const config = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
  const set = [config.webContentsDebuggingEnabled, config.android?.webContentsDebuggingEnabled]
  if (set.some((value) => value !== undefined && value !== false)) {
    console.error("::error::The APK'"'"'s capacitor.config.json turns web view debugging on.")
    process.exit(1)
  }
' "$work/capacitor.config.json"

# Every call in the app's code that sets the switch. R8 renames Capacitor's classes, but not
# Android's own method, so each call is found by what it calls. There must be one, Bridge's, and
# what it passes must be a value read at run time: the last instruction before the call that
# writes the register it passes is a field read (`iget-boolean`, `sget-boolean`) or a call's
# result (`move-result`, where R8 didn't inline CapConfig's getter), never a constant.
unzip -q "$apk" 'classes*.dex' -d "$work/dex"
for dex in "$work"/dex/classes*.dex; do
  "$tools/dexdump" -d "$dex" | cut -d '|' -f 2-
done > "$work/code.txt"
call='Landroid/webkit/WebView;\.setWebContentsDebuggingEnabled:(Z)V'
calls="$(grep -c "$call" "$work/code.txt" || true)"
[[ "$calls" == 1 ]] ||
  fail "The APK's code sets web view debugging in $calls places; only Capacitor's Bridge may, from its config."
grep -B 40 "$call" "$work/code.txt" |
  awk '
    { lines[NR] = $0 }
    END {
      if (!match(lines[NR], /\{v[0-9]+( \.\. v[0-9]+)?\}/)) exit 1
      register = substr(lines[NR], RSTART + 1, RLENGTH - 2)
      sub(/ .*/, "", register)
      for (at = NR - 1; at >= 1; at--) {
        split(lines[at], word, /[ ,]+/)
        # dexdump writes an instruction as "<4-digit offset>: <op> <dest>, ...".
        op = word[2]; dest = word[3]
        if (dest != register) continue
        if (op ~ /^(iget-boolean|sget-boolean|move-result)$/) exit 0
        if (op ~ /^(invoke|if-|goto|return|throw|check-cast|instance-of|fill|switch)/) continue
        exit 1
      }
      exit 1
    }
  ' || fail "The one call that sets web view debugging doesn't pass a value read from a field or a call's result."

echo "novadeck-android.apk $name ($code): signed, not debuggable, web view debugging off."
